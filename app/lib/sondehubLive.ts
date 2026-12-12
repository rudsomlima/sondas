/**
 * Canal ao vivo do SondeHub (só servidor): uma conexão MQTT sobre WebSocket que
 * recebe os quadros de todas as sondas assim que chegam, no lugar de consultar
 * /sondes a cada ciclo do cron — é o que a documentação deles recomenda.
 *
 * Guarda em memória só o ÚLTIMO quadro de cada sonda (12 h). Ao conectar, uma
 * consulta única a /sondes traz o que aconteceu antes. Canal caído: volta a
 * valer a consulta por ciclo, e cada ciclo tenta reconectar.
 *
 * O endereço é sempre o devolvido pela API deles, através de sondehubGate.ts:
 * se o SondeHub recusa o servidor, não conectamos por outro caminho.
 *
 * Não tem relação com o MQTT antigo do receptor (removido do projeto).
 */
import type { MqttClient } from 'mqtt'
import { fetchSondeHubLastFrames, parseSondeHubFrame, sondeHubFetch, type SondeHubLastFrame } from './sondehub'
import { SONDEHUB_USER_AGENT } from './sondehubGate'

const KEEP_MS = 12 * 60 * 60_000
const CONNECT_TIMEOUT_MS = 15_000
// Há sempre sonda no ar em algum lugar do mundo: silêncio = conexão morta.
const SILENCE_MS = 3 * 60_000
const RETRY_MIN_MS = 60_000
const RETRY_MAX_MS = 60 * 60_000
const MAX_FUTURE_MS = 10 * 60_000

export type LiveFrameListener = (serial: string, frame: SondeHubLastFrame) => void

interface LiveState {
  frames: Map<string, SondeHubLastFrame>
  client?: MqttClient
  connecting?: Promise<void>
  connected: boolean
  seeded: boolean
  since?: number
  lastMessageAt: number
  received: number
  nextTryAt: number
  retryMs: number
  error?: string
  listener?: LiveFrameListener
}
// globalThis: cada rota do Next tem a sua cópia do módulo, a conexão é uma só.
const g = globalThis as unknown as { __sondehubLive?: LiveState }
const live: LiveState = g.__sondehubLive ??= {
  frames: new Map(), connected: false, seeded: false, lastMessageAt: 0, received: 0, nextTryAt: 0, retryMs: 0,
}

const isUp = () => live.connected && Date.now() - live.lastMessageAt < SILENCE_MS

function keepLatest(serial: string, frame: SondeHubLastFrame): boolean {
  const at = frame.reportDate.getTime(), now = Date.now()
  if (at > now + MAX_FUTURE_MS || now - at > KEEP_MS) return false
  const prev = live.frames.get(serial)
  if (prev && prev.reportDate.getTime() >= at) return false
  live.frames.set(serial, frame)
  return true
}

function onMessage(payload: Buffer) {
  live.lastMessageAt = Date.now()
  let data: unknown
  try { data = JSON.parse(payload.toString()) } catch { return }
  for (const raw of Array.isArray(data) ? data : [data]) {
    if (!raw || typeof raw !== 'object' || typeof raw.serial !== 'string') continue
    const frame = parseSondeHubFrame(raw)
    if (!frame) continue
    live.received++
    if (keepLatest(raw.serial, frame)) live.listener?.(raw.serial, frame)
  }
}

/** Fecha a conexão atual; a próxima tentativa espera cada vez mais. */
function drop(reason: string) {
  const client = live.client
  console.error(`[sondehubLive] canal fechado: ${reason}`)
  live.client = undefined
  live.connected = false
  live.seeded = false
  live.error = reason
  live.retryMs = Math.min(RETRY_MAX_MS, live.retryMs ? live.retryMs * 2 : RETRY_MIN_MS)
  live.nextTryAt = Date.now() + live.retryMs
  client?.end(true)
}

async function connect(): Promise<void> {
  const res = await sondeHubFetch('https://api.v2.sondehub.org/sondes/websocket', {
    cache: 'no-store', signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`endereço do canal: HTTP ${res.status}`)
  const url = (await res.text()).trim().replace(/^"|"$/g, '')
  const { protocol, hostname } = new URL(url)
  if (protocol !== 'wss:') throw new Error(`endereço do canal inesperado (${hostname})`)

  const { default: mqtt } = await import('mqtt')
  const client = mqtt.connect(url, {
    clientId: `sondas-monitor-${crypto.randomUUID()}`,
    protocolVersion: 4, keepalive: 30, connectTimeout: CONNECT_TIMEOUT_MS,
    reconnectPeriod: 0, // o endereço pode expirar: quem reconecta é o próximo ciclo
    wsOptions: { headers: { 'User-Agent': SONDEHUB_USER_AGENT } },
  })
  live.client = client
  client.on('message', (_topic, payload) => { if (live.client === client) onMessage(payload) })
  // Um 'error' sem ouvinte derrubaria o processo, inclusive depois de fechado.
  client.on('error', e => { if (live.client === client) drop(e.message) })
  client.on('close', () => { if (live.client === client) drop('conexão encerrada') })
  await new Promise<void>((resolve, reject) => {
    client.once('connect', () => client.subscribe('batch', { qos: 0 }, e => (e ? reject(e) : resolve())))
    client.once('close', () => reject(new Error(live.error ?? 'conexão recusada')))
    setTimeout(() => reject(new Error('tempo esgotado')), CONNECT_TIMEOUT_MS + 1000).unref()
  })
  live.connected = true
  live.since = live.lastMessageAt = Date.now()
  live.error = undefined
  console.log('[sondehubLive] canal ao vivo conectado')
}

/** Mantém o canal aberto (chamado a cada ciclo do cron). Nunca lança. */
async function ensureLive(): Promise<void> {
  if (live.connected && !isUp()) drop('sem mensagens')
  // Conexão que durou zera a espera; uma que cai logo depois de abrir, não.
  if (isUp() && Date.now() - (live.since ?? 0) > SILENCE_MS) live.retryMs = 0
  if (isUp() || Date.now() < live.nextTryAt) return
  live.connecting ??= connect()
    .catch(e => {
      // O 'close'/'error' do cliente já pode ter fechado e marcado a espera.
      if (live.client || Date.now() >= live.nextTryAt) drop(e instanceof Error ? e.message : String(e))
    })
    .finally(() => { live.connecting = undefined })
  await live.connecting
}

/**
 * Último quadro de cada sonda do mundo nas últimas 12 h, pelo canal ao vivo. Com
 * o canal fora, consulta a API como antes (lança se ela também falhar).
 */
export async function readSondeHubLastFrames(onFrame?: LiveFrameListener): Promise<Map<string, SondeHubLastFrame>> {
  if (onFrame) live.listener = onFrame
  await ensureLive()
  if (!isUp() || !live.seeded) {
    const upBefore = isUp()
    const snapshot = await fetchSondeHubLastFrames()
    for (const [serial, frame] of snapshot) keepLatest(serial, frame)
    if (upBefore && isUp()) live.seeded = true
  }
  const limit = Date.now() - KEEP_MS
  for (const [serial, f] of live.frames) if (f.reportDate.getTime() < limit) live.frames.delete(serial)
  return new Map(live.frames)
}

/** Os quadros em memória se o canal está no ar e completo; senão null (sem consultar nada). */
export function liveSondeHubFrames(): Map<string, SondeHubLastFrame> | null {
  return isUp() && live.seeded ? live.frames : null
}

/** Estado do canal, pro diagnóstico em /api/sonde-registry/status. */
export function sondeHubLiveStatus() {
  const up = isUp()
  return {
    connected: up, since: up ? live.since : undefined, lastMessageAt: live.lastMessageAt || undefined,
    received: live.received, sondes: live.frames.size, error: up ? undefined : live.error,
  }
}
