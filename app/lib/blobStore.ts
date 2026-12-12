/**
 * Persistência do histórico anual no Cloudflare R2 (API S3-compatível).
 * Um arquivo JSON por ano, atualizado incrementalmente.
 *
 * Variáveis de ambiente necessárias (configurar no painel da Vercel e no
 * arquivo .env.local para desenvolvimento local):
 *   R2_ACCOUNT_ID        — ID da conta Cloudflare (ex.: "abc123")
 *   R2_ACCESS_KEY_ID     — chave de acesso do token R2
 *   R2_SECRET_ACCESS_KEY — chave secreta do token R2
 *   R2_BUCKET_NAME       — nome do bucket (ex.: "sondas")
 *
 * Sem essas variáveis (ex.: dev local sem .env.local), as funções são no-op.
 */
import { S3Client, GetObjectCommand, PutObjectCommand, ListObjectsV2Command, DeleteObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { LocalStoreClient } from './localStore'
import type { YearStore, PollStatus, KnownReceiverEntry } from './types'
import type { TodayFlight } from './radiosondy'
import type { SondeRegistryYear } from './sondeRegistry'
import type { ReceiverStationsFile } from './receiverStations'

export type { YearStore }

// Com DATA_DIR definido, tudo vai pra disco (app/lib/localStore.ts) e o R2 nem
// é consultado; sem ele vale o R2, e sem credenciais as funções são no-op.
function getClient(): S3Client | null {
  if (process.env.DATA_DIR) return new LocalStoreClient(process.env.DATA_DIR) as unknown as S3Client
  const accountId = process.env.R2_ACCOUNT_ID
  const accessKeyId = process.env.R2_ACCESS_KEY_ID
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY
  if (!accountId || !accessKeyId || !secretAccessKey) return null
  return new S3Client({
    region: 'auto',
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
  })
}

function bucket(): string {
  return process.env.R2_BUCKET_NAME || 'sondas'
}

const DEFAULT_STATION_ID = '82599'

function pathFor(station: string, year: number) {
  return station === DEFAULT_STATION_ID
    ? `sondas/history-${year}.json`
    : `sondas/history-${station}-${year}.json`
}

export async function readYearStore(station: string, year: number): Promise<YearStore | null> {
  const client = getClient()
  if (!client) return null
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: bucket(), Key: pathFor(station, year) }))
    const body = await res.Body?.transformToString()
    if (!body) return null
    return JSON.parse(body)
  } catch (e: any) {
    // NoSuchKey = arquivo ainda não existe (estação/ano novo) — não é erro.
    if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null
    console.error('[R2] readYearStore falhou:', e)
    return null
  }
}

export async function writeYearStore(station: string, store: YearStore): Promise<void> {
  const client = getClient()
  if (!client) return
  try {
    await client.send(new PutObjectCommand({
      Bucket: bucket(),
      Key: pathFor(station, store.year),
      Body: JSON.stringify(store),
      ContentType: 'application/json',
    }))
  } catch (e) {
    console.error('[R2] writeYearStore falhou:', e)
  }
}

export interface R2FileInfo {
  key: string
  station: string
  year: number
  sizeBytes: number
  lastModified: string
}

// Lista todos os arquivos de histórico no R2 usando apenas metadados S3
// (sem ler o conteúdo de cada arquivo — rápido, independente do nº de arquivos).
export async function listYearStores(): Promise<R2FileInfo[]> {
  const client = getClient()
  if (!client) return []
  try {
    const result: R2FileInfo[] = []
    let continuationToken: string | undefined
    do {
      const res = await client.send(new ListObjectsV2Command({
        Bucket: bucket(),
        Prefix: 'sondas/',
        ContinuationToken: continuationToken,
      }))
      for (const obj of res.Contents ?? []) {
        if (!obj.Key?.endsWith('.json')) continue
        const m = obj.Key.match(/history-(?:(\d+)-)?(\d{4})\.json$/)
        if (!m) continue
        result.push({
          key: obj.Key,
          station: m[1] ?? DEFAULT_STATION_ID,
          year: parseInt(m[2]),
          sizeBytes: obj.Size ?? 0,
          lastModified: obj.LastModified?.toISOString() ?? '',
        })
      }
      continuationToken = res.NextContinuationToken
    } while (continuationToken)
    return result.sort((a, b) => b.year - a.year || a.station.localeCompare(b.station))
  } catch (e) {
    console.error('[R2] listYearStores falhou:', e)
    return []
  }
}

/**
 * Remove os lançamentos de UM mês do YearStore, mantendo o resto do ano.
 * É o que o botão "Deletar mês" do /historico usa: antes ele só limpava o
 * cache do navegador e logo em seguida ressincronizava o mês do servidor, e o
 * mês voltava sempre. Apaga de verdade e não tem desfazer.
 *
 * `freeze` marca o mês como "completo" (`monthsComplete`) — é o que impede a
 * sincronização automática de rebuscá-lo na Wyoming e ressuscitar tudo na
 * próxima carga da página. Só vale pra mês PASSADO: congelar o mês corrente
 * travaria a coleta dos lançamentos que ainda vão acontecer.
 *
 * Devolve quantos lançamentos foram removidos e se o mês ficou congelado.
 */
export async function deleteMonthFromYearStore(
  station: string, year: number, month: number, freeze: boolean,
): Promise<{ removed: number; frozen: boolean }> {
  const store = await readYearStore(station, year)
  if (!store) return { removed: 0, frozen: false }
  const kept = (store.launches ?? []).filter(l => l.month !== month)
  const removed = (store.launches ?? []).length - kept.length
  const monthsComplete = store.monthsComplete ?? []
  const frozen = freeze && !monthsComplete.includes(month)
  if (removed === 0 && !frozen) return { removed: 0, frozen: false }
  await writeYearStore(station, {
    ...store,
    launches: kept,
    monthsComplete: frozen ? [...monthsComplete, month] : monthsComplete,
    updatedAt: Date.now(),
  })
  return { removed, frozen: freeze }
}

export async function deleteYearStore(station: string, year: number): Promise<void> {
  const client = getClient()
  if (!client) return
  try {
    await client.send(new DeleteObjectCommand({ Bucket: bucket(), Key: pathFor(station, year) }))
  } catch (e) {
    console.error('[R2] deleteYearStore falhou:', e)
  }
}

// Retorna tamanho em bytes de um arquivo específico sem baixar o conteúdo.
export async function getYearStoreSize(station: string, year: number): Promise<number> {
  const client = getClient()
  if (!client) return 0
  try {
    const res = await client.send(new HeadObjectCommand({ Bucket: bucket(), Key: pathFor(station, year) }))
    return res.ContentLength ?? 0
  } catch {
    return 0
  }
}

// Lista TODOS os objetos no bucket (não só histórico) — para o painel de gestão.
export interface R2AnyObject {
  key: string
  sizeBytes: number
  lastModified: string
}

export async function listAllR2Objects(): Promise<R2AnyObject[]> {
  const client = getClient()
  if (!client) return []
  try {
    const result: R2AnyObject[] = []
    let continuationToken: string | undefined
    do {
      const res = await client.send(new ListObjectsV2Command({
        Bucket: bucket(),
        Prefix: 'sondas/',
        ContinuationToken: continuationToken,
      }))
      for (const obj of res.Contents ?? []) {
        if (!obj.Key) continue
        result.push({
          key: obj.Key,
          sizeBytes: obj.Size ?? 0,
          lastModified: obj.LastModified?.toISOString() ?? '',
        })
      }
      continuationToken = res.NextContinuationToken
    } while (continuationToken)
    return result.sort((a, b) => a.key.localeCompare(b.key))
  } catch (e) {
    console.error('[R2] listAllR2Objects falhou:', e)
    return []
  }
}

export async function deleteR2Object(key: string): Promise<void> {
  const client = getClient()
  if (!client) return
  try {
    await client.send(new DeleteObjectCommand({ Bucket: bucket(), Key: key }))
  } catch (e) {
    console.error('[R2] deleteR2Object falhou:', e)
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// Histórico de bateria e power por receptor
// Caminho: sondas/receivers/{receiverKey}/{type}-history.json
// ──────────────────────────────────────────────────────────────────────────────
function receiverHistoryPath(key: string, type: 'power' | 'batt' | 'boot'): string {
  return `sondas/receivers/${key}/${type}-history.json`
}

export async function readReceiverHistory<T>(key: string, type: 'power' | 'batt' | 'boot'): Promise<T[] | null> {
  const client = getClient()
  if (!client) return null
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: bucket(), Key: receiverHistoryPath(key, type) }))
    const body = await res.Body?.transformToString()
    if (!body) return null
    const arr = JSON.parse(body)
    return Array.isArray(arr) ? arr : null
  } catch (e: any) {
    if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null
    console.error('[R2] readReceiverHistory falhou:', e)
    return null
  }
}

export async function writeReceiverHistory<T>(key: string, type: 'power' | 'batt' | 'boot', data: T[]): Promise<void> {
  const client = getClient()
  if (!client) return
  try {
    await client.send(new PutObjectCommand({
      Bucket: bucket(),
      Key: receiverHistoryPath(key, type),
      Body: JSON.stringify(data),
      ContentType: 'application/json',
    }))
  } catch (e) {
    console.error('[R2] writeReceiverHistory falhou:', e)
  }
}

export interface ReceiverHistoryFile {
  key:          string   // receiverKey (ex.: "home_rdz01")
  type:         'power' | 'batt' | 'boot'
  r2Key:        string   // caminho completo no R2
  sizeBytes:    number
  lastModified: string
}

export async function listReceiverHistories(): Promise<ReceiverHistoryFile[]> {
  const client = getClient()
  if (!client) return []
  try {
    const result: ReceiverHistoryFile[] = []
    let continuationToken: string | undefined
    do {
      const res = await client.send(new ListObjectsV2Command({
        Bucket: bucket(),
        Prefix: 'sondas/receivers/',
        ContinuationToken: continuationToken,
      }))
      for (const obj of res.Contents ?? []) {
        if (!obj.Key) continue
        const m = obj.Key.match(/receivers\/([^/]+)\/(power|batt|boot)-history\.json$/)
        if (!m) continue
        result.push({
          key:          m[1],
          type:         m[2] as 'power' | 'batt' | 'boot',
          r2Key:        obj.Key,
          sizeBytes:    obj.Size ?? 0,
          lastModified: obj.LastModified?.toISOString() ?? '',
        })
      }
      continuationToken = res.NextContinuationToken
    } while (continuationToken)
    return result
  } catch (e) {
    console.error('[R2] listReceiverHistories falhou:', e)
    return []
  }
}

export async function deleteReceiverHistory(key: string): Promise<void> {
  const client = getClient()
  if (!client) return
  try {
    await Promise.all([
      client.send(new DeleteObjectCommand({ Bucket: bucket(), Key: receiverHistoryPath(key, 'power') })),
      client.send(new DeleteObjectCommand({ Bucket: bucket(), Key: receiverHistoryPath(key, 'batt') })),
      client.send(new DeleteObjectCommand({ Bucket: bucket(), Key: receiverHistoryPath(key, 'boot') })),
    ])
  } catch (e) {
    console.error('[R2] deleteReceiverHistory falhou:', e)
  }
}


// ──────────────────────────────────────────────────────────────────────────────
// Auto-descoberta via reporte HTTP direto (ver /api/receiver-report e
// KnownReceiverEntry em types.ts) — decoupled do registro acima (que é
// específico do polling MQTT server-side e exige brokerUrl). Qualquer
// receptor que reporte algo aqui vira automaticamente descobrível pelo
// navegador, sem precisar de MQTT nem de cadastro manual.
// ──────────────────────────────────────────────────────────────────────────────
const KNOWN_RECEIVERS_KEY = 'sondas/known-receivers.json'
const KNOWN_RECEIVER_REWRITE_THRESHOLD_MS = 10 * 60_000 // evita reescrever a cada report (pmu/sleep/power/fw chegam separados)

export async function readKnownReceivers(): Promise<KnownReceiverEntry[]> {
  const client = getClient()
  if (!client) return []
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: bucket(), Key: KNOWN_RECEIVERS_KEY }))
    const body = await res.Body?.transformToString()
    if (!body) return []
    const arr = JSON.parse(body)
    return Array.isArray(arr) ? arr : []
  } catch (e: any) {
    if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return []
    console.error('[R2] readKnownReceivers falhou:', e)
    return []
  }
}

export async function upsertKnownReceiver(prefix: string): Promise<void> {
  const client = getClient()
  if (!client) return
  const entries = await readKnownReceivers()
  const now = Date.now()
  const existing = entries.find(e => e.prefix === prefix)
  if (existing && now - existing.lastSeenAt < KNOWN_RECEIVER_REWRITE_THRESHOLD_MS) return // já visto recentemente, não reescreve à toa
  if (existing) existing.lastSeenAt = now
  else entries.push({ prefix, firstSeenAt: now, lastSeenAt: now })
  try {
    await client.send(new PutObjectCommand({
      Bucket: bucket(), Key: KNOWN_RECEIVERS_KEY, Body: JSON.stringify(entries), ContentType: 'application/json',
    }))
  } catch (e) {
    console.error('[R2] upsertKnownReceiver falhou:', e)
  }
}

// Remove um prefix da lista de auto-descoberta (não apaga histórico
// power/batt do receptor — ver deleteReceiverHistory pra isso). Sem isso,
// um receptor que reportou uma vez (mesmo de teste) ficava "zumbi": o botão
// "Remover da lista" só limpava o localStorage do navegador, e o próximo
// carregamento de /meu-receptor re-adicionava o prefix de volta a partir
// deste arquivo no R2.
export async function deleteKnownReceiver(prefix: string): Promise<void> {
  const client = getClient()
  if (!client) return
  const entries = await readKnownReceivers()
  const next = entries.filter(e => e.prefix !== prefix)
  if (next.length === entries.length) return // prefix não estava na lista
  try {
    await client.send(new PutObjectCommand({
      Bucket: bucket(), Key: KNOWN_RECEIVERS_KEY, Body: JSON.stringify(next), ContentType: 'application/json',
    }))
  } catch (e) {
    console.error('[R2] deleteKnownReceiver falhou:', e)
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// Cache de voos ao vivo por estação (SondeHub + radiosondy.info), pra não
// todo mundo que abrir /historico reprocessar o feed global sozinho.
// Caminho: sondas/live/{station}.json
// ──────────────────────────────────────────────────────────────────────────────
export interface LiveFlightsSnapshot {
  updatedAt: number
  flights:   TodayFlight[]
}

function liveFlightsPath(station: string): string {
  return `sondas/live/${station}.json`
}

export async function readLiveFlights(station: string): Promise<LiveFlightsSnapshot | null> {
  const client = getClient()
  if (!client) return null
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: bucket(), Key: liveFlightsPath(station) }))
    const body = await res.Body?.transformToString()
    return body ? JSON.parse(body) : null
  } catch (e: any) {
    if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null
    console.error('[R2] readLiveFlights falhou:', e)
    return null
  }
}

export async function writeLiveFlights(station: string, snapshot: LiveFlightsSnapshot): Promise<void> {
  const client = getClient()
  if (!client) return
  try {
    await client.send(new PutObjectCommand({
      Bucket: bucket(),
      Key: liveFlightsPath(station),
      Body: JSON.stringify(snapshot),
      ContentType: 'application/json',
    }))
  } catch (e) {
    console.error('[R2] writeLiveFlights falhou:', e)
  }
}

const POLL_STATUS_KEY = 'sondas/poll-status.json'

export async function readPollStatus(): Promise<PollStatus | null> {
  const client = getClient()
  if (!client) return null
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: bucket(), Key: POLL_STATUS_KEY }))
    const body = await res.Body?.transformToString()
    return body ? JSON.parse(body) : null
  } catch (e: any) {
    if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null
    console.error('[R2] readPollStatus falhou:', e)
    return null
  }
}

export async function writePollStatus(status: PollStatus): Promise<void> {
  const client = getClient()
  if (!client) return
  try {
    await client.send(new PutObjectCommand({
      Bucket: bucket(),
      Key: POLL_STATUS_KEY,
      Body: JSON.stringify(status),
      ContentType: 'application/json',
    }))
  } catch (e) {
    console.error('[R2] writePollStatus falhou:', e)
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// Firmware (auto-OTA): o app funciona como o "servidor OTA" do próprio
// usuário (ver conn-ota.cpp no firmware). Um slot por receptor (mesma chave
// receiverKey() usada no histórico de power/batt) — cada receptor cadastrado
// pode ter seu próprio firmware/versão publicados. Upload via
// /api/firmware/[receiver]/upload (Meu Receptor), servido em
// /api/firmware/[receiver]/version e /api/firmware/[receiver]/ino.
// ──────────────────────────────────────────────────────────────────────────────
function firmwareMetaPath(key: string) { return `sondas/firmware/${key}/meta.json` }
function firmwareBinPath(key: string) { return `sondas/firmware/${key}/firmware.bin` }

export interface FirmwareMeta {
  version:    string
  uploadedAt: number
  sizeBytes:  number
}

export async function readFirmwareMeta(key: string): Promise<FirmwareMeta | null> {
  const client = getClient()
  if (!client) return null
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: bucket(), Key: firmwareMetaPath(key) }))
    const body = await res.Body?.transformToString()
    return body ? JSON.parse(body) : null
  } catch (e: any) {
    if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null
    console.error('[R2] readFirmwareMeta falhou:', e)
    return null
  }
}

export async function writeFirmwareBinary(key: string, bin: Uint8Array, version: string): Promise<void> {
  const client = getClient()
  if (!client) throw new Error('R2 não configurado')
  await client.send(new PutObjectCommand({
    Bucket: bucket(), Key: firmwareBinPath(key), Body: bin, ContentType: 'application/octet-stream',
  }))
  const meta: FirmwareMeta = { version, uploadedAt: Date.now(), sizeBytes: bin.byteLength }
  await client.send(new PutObjectCommand({
    Bucket: bucket(), Key: firmwareMetaPath(key), Body: JSON.stringify(meta), ContentType: 'application/json',
  }))
}

/**
 * Despublica o firmware deste receptor (apaga binário + metadados).
 *
 * Com o meta.json ausente, /api/firmware/[receiver]/version passa a responder
 * 404, e o `checkAutoOta()` do firmware trata `code != 200` como "sem
 * novidade" e segue o fluxo normal — ou seja, apagar aqui é a forma limpa de
 * desarmar o auto-OTA pelo lado do servidor, sem precisar mexer no receptor.
 * Existe porque o firmware atualiza sempre que a versão publicada é
 * DIFERENTE da instalada, não "mais nova": um binário antigo esquecido aqui
 * faz o receptor se reverter para ele a cada boot.
 */
export async function deleteFirmware(key: string): Promise<void> {
  const client = getClient()
  if (!client) return
  // Apaga o meta ANTES do binário: é o meta que faz /version responder 200 e
  // dispara o download. Na ordem inversa, uma falha no meio deixaria o
  // receptor baixando um binário que já não existe.
  for (const path of [firmwareMetaPath(key), firmwareBinPath(key)]) {
    try {
      await client.send(new DeleteObjectCommand({ Bucket: bucket(), Key: path }))
    } catch (e) {
      console.error('[R2] deleteFirmware falhou:', path, e)
      throw e
    }
  }
}

export async function readFirmwareBinary(key: string): Promise<Uint8Array | null> {
  const client = getClient()
  if (!client) return null
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: bucket(), Key: firmwareBinPath(key) }))
    const bytes = await res.Body?.transformToByteArray()
    return bytes ?? null
  } catch (e: any) {
    if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null
    console.error('[R2] readFirmwareBinary falhou:', e)
    return null
  }
}

// Versão que o RECEPTOR reportou ter instalada (ver reportVersion em
// conn-report.cpp, chamado uma vez por boot) — distinto do FirmwareMeta acima
// (o que está PUBLICADO/disponível pra baixar). Permite o painel mostrar
// "instalado vX" vs "publicado vY" e destacar quando estão desatualizados.
export interface InstalledFirmware {
  version:      string
  reportedAt:   number
}

function installedVersionPath(key: string) { return `sondas/receivers/${key}/version.json` }

export async function readInstalledFirmware(key: string): Promise<InstalledFirmware | null> {
  const client = getClient()
  if (!client) return null
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: bucket(), Key: installedVersionPath(key) }))
    const body = await res.Body?.transformToString()
    return body ? JSON.parse(body) : null
  } catch (e: any) {
    if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null
    console.error('[R2] readInstalledFirmware falhou:', e)
    return null
  }
}

// Última falha de auto-OTA reportada pelo receptor (reportOtaFail em
// conn-ota.cpp/conn-report.cpp) — sobrescrita a cada tentativa malsucedida,
// não é histórico. Some sozinha quando uma atualização finalmente dá certo
// (o boot novo reporta "installed" com a versão nova; ver limpeza no POST
// do route de report, que apaga isto quando installed.version == published).
export interface OtaFailInfo {
  stage:      string
  httpCode?:  number
  len?:       number
  remote?:    string
  at:         number
}

function otaFailPath(key: string) { return `sondas/receivers/${key}/ota-fail.json` }

export async function readOtaFail(key: string): Promise<OtaFailInfo | null> {
  const client = getClient()
  if (!client) return null
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: bucket(), Key: otaFailPath(key) }))
    const body = await res.Body?.transformToString()
    return body ? JSON.parse(body) : null
  } catch (e: any) {
    if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null
    console.error('[R2] readOtaFail falhou:', e)
    return null
  }
}

export async function writeOtaFail(key: string, info: Omit<OtaFailInfo, 'at'>): Promise<void> {
  const client = getClient()
  if (!client) return
  try {
    const data: OtaFailInfo = { ...info, at: Date.now() }
    await client.send(new PutObjectCommand({
      Bucket: bucket(), Key: otaFailPath(key), Body: JSON.stringify(data), ContentType: 'application/json',
    }))
  } catch (e) {
    console.error('[R2] writeOtaFail falhou:', e)
  }
}

export async function deleteOtaFail(key: string): Promise<void> {
  const client = getClient()
  if (!client) return
  try {
    await client.send(new DeleteObjectCommand({ Bucket: bucket(), Key: otaFailPath(key) }))
  } catch (e) {
    console.error('[R2] deleteOtaFail falhou:', e)
  }
}

export async function writeInstalledFirmware(key: string, version: string): Promise<void> {
  const client = getClient()
  if (!client) return
  try {
    const data: InstalledFirmware = { version, reportedAt: Date.now() }
    await client.send(new PutObjectCommand({
      Bucket: bucket(), Key: installedVersionPath(key), Body: JSON.stringify(data), ContentType: 'application/json',
    }))
    // Instalou algo novo: qualquer falha de OTA anterior perdeu o sentido.
    await deleteOtaFail(key)
  } catch (e) {
    console.error('[R2] writeInstalledFirmware falhou:', e)
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// "Live status" (branch mqtt-cfg-only): substitui, pro painel "Meu receptor"
// em /painel, o que antes vinha ao vivo via tópicos MQTT pmu/sleep/power —
// agora o firmware reporta via HTTP direto (/api/receiver-report) e o
// navegador faz polling deste snapshot (useReceiverLiveStatus.ts). Não é
// histórico (isso já existe em readReceiverHistory) — é só "o último estado
// conhecido", sobrescrito a cada report, merge por campo (um report só de
// pmu não apaga o sleep/power já conhecidos).
// ──────────────────────────────────────────────────────────────────────────────
import type { RdzPmu, RdzSleep, RdzPower, RdzNet, RdzBoot } from './mqtt'

export interface ReceiverLiveStatus {
  pmu?:       RdzPmu
  sleep?:     RdzSleep
  power?:     RdzPower
  net?:       RdzNet
  boot?:      RdzBoot
  updatedAt:  number
}

function liveStatusPath(key: string) { return `sondas/receivers/${key}/live.json` }

export async function readReceiverLiveStatus(key: string): Promise<ReceiverLiveStatus | null> {
  const client = getClient()
  if (!client) return null
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: bucket(), Key: liveStatusPath(key) }))
    const body = await res.Body?.transformToString()
    return body ? JSON.parse(body) : null
  } catch (e: any) {
    if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null
    console.error('[R2] readReceiverLiveStatus falhou:', e)
    return null
  }
}

export async function writeReceiverLiveStatus(
  key: string,
  data: { pmu?: RdzPmu; sleep?: RdzSleep; power?: RdzPower; net?: RdzNet; boot?: RdzBoot },
  // Mesmo instante usado por recordCollected (receiverCollect.ts) pro mesmo
  // reporte — sem isso, o live-status (lido pelo navegador, "reportedAt" em
  // useBatteryHistory) e o ponto gravado no histórico (R2) tinham cada um seu
  // próprio Date.now(), a poucos ms/s de distância: a mesma leitura de
  // bateria aparecia como DOIS pontos no gráfico quando o cache local
  // (gravado com o carimbo do live-status) se mesclava com o R2 (gravado com
  // este outro carimbo).
  now: number = Date.now(),
): Promise<void> {
  const client = getClient()
  if (!client) return
  try {
    const prev = await readReceiverLiveStatus(key)
    const next: ReceiverLiveStatus = {
      pmu:   data.pmu   ?? prev?.pmu,
      sleep: data.sleep ?? prev?.sleep,
      power: data.power ?? prev?.power,
      // IP público vazio no report (ainda não descobriu) não apaga o já conhecido.
      net:   data.net ? { ...data.net, publicIp: data.net.publicIp ?? prev?.net?.publicIp } : prev?.net,
      boot:  data.boot ?? prev?.boot,
      updatedAt: now,
    }
    await client.send(new PutObjectCommand({
      Bucket: bucket(), Key: liveStatusPath(key), Body: JSON.stringify(next), ContentType: 'application/json',
    }))
  } catch (e) {
    console.error('[R2] writeReceiverLiveStatus falhou:', e)
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// Config remota completa via HTTP (substitui cfg/get, cfg/set do MQTT
// legado — ver conn-cfg.cpp/cfgchannel.cpp no firmware). Três peças:
//  - snapshot: o firmware empurra a config (redigida) uma vez por boot;
//  - request:  o navegador enfileira uma mudança; o firmware faz polling
//              (boot + periódico enquanto acordado) e aplica;
//  - result:   o firmware reporta o resultado; o navegador faz polling.
// ──────────────────────────────────────────────────────────────────────────────
export interface ConfigSnapshot {
  config:    Record<string, string>
  updatedAt: number
}

export interface ConfigRequest {
  reqId:     string
  auth:      string
  apply:     'live' | 'reboot'
  changes:   Record<string, string>
  createdAt: number
}

export interface ConfigResult {
  reqId:       string
  ok:          boolean
  error?:      string
  rebooting?:  boolean
  resolvedAt:  number
}

function configSnapshotPath(key: string) { return `sondas/receivers/${key}/config-snapshot.json` }
function configRequestPath(key: string) { return `sondas/receivers/${key}/config-request.json` }
function configResultPath(key: string) { return `sondas/receivers/${key}/config-result.json` }

async function readJsonKey<T>(key: string): Promise<T | null> {
  const client = getClient()
  if (!client) return null
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: bucket(), Key: key }))
    const body = await res.Body?.transformToString()
    return body ? JSON.parse(body) : null
  } catch (e: any) {
    if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null
    console.error(`[R2] readJsonKey(${key}) falhou:`, e)
    return null
  }
}

async function writeJsonKey(key: string, data: unknown): Promise<void> {
  const client = getClient()
  if (!client) return
  try {
    await client.send(new PutObjectCommand({
      Bucket: bucket(), Key: key, Body: JSON.stringify(data), ContentType: 'application/json',
    }))
  } catch (e) {
    console.error(`[R2] writeJsonKey(${key}) falhou:`, e)
  }
}

async function deleteJsonKey(key: string): Promise<void> {
  const client = getClient()
  if (!client) return
  try {
    await client.send(new DeleteObjectCommand({ Bucket: bucket(), Key: key }))
  } catch (e) {
    console.error(`[R2] deleteJsonKey(${key}) falhou:`, e)
  }
}

export const readConfigSnapshot = (key: string) => readJsonKey<ConfigSnapshot>(configSnapshotPath(key))
export const writeConfigSnapshot = (key: string, config: Record<string, string>) =>
  writeJsonKey(configSnapshotPath(key), { config, updatedAt: Date.now() } as ConfigSnapshot)

export const readConfigRequest = (key: string) => readJsonKey<ConfigRequest>(configRequestPath(key))
export const writeConfigRequest = (key: string, req: Omit<ConfigRequest, 'createdAt'>) =>
  writeJsonKey(configRequestPath(key), { ...req, createdAt: Date.now() } as ConfigRequest)
export const deleteConfigRequest = (key: string) => deleteJsonKey(configRequestPath(key))

// Liga/desliga do registro de histórico por receptor (gráficos "Tensão da
// bateria" e "Deep Sleep / Power" em /meu-receptor). Desligado = o servidor
// nem lê nem grava power-history.json/batt-history.json a cada reporte
// (receiverCollect.ts) — o estado "agora" (live-status) continua gravando.
// Ausente = tudo ligado (comportamento de antes).
export interface HistorySettings {
  batt:  boolean
  power: boolean
}
export const DEFAULT_HISTORY_SETTINGS: HistorySettings = { batt: true, power: true }
function historySettingsPath(key: string) { return `sondas/receivers/${key}/history-settings.json` }
export async function readHistorySettings(key: string): Promise<HistorySettings> {
  const raw = await readJsonKey<Partial<HistorySettings>>(historySettingsPath(key))
  return {
    batt: raw?.batt !== false,
    power: raw?.power !== false,
  }
}
export const writeHistorySettings = (key: string, s: HistorySettings) => writeJsonKey(historySettingsPath(key), s)

// Turbo remoto manual (ver app/api/receiver-power/boost): um pedido por
// receptor, o mais recente vence. auth = HMAC(mqtt.cfgsecret, reqId+"|"+until),
// verificado pelo firmware (o servidor não tem o segredo).
export interface PowerBoostRequest {
  reqId:     string
  auth:      string
  until:     number // epoch s; 0 = cancelar
  createdAt: number
}
function powerBoostPath(key: string) { return `sondas/receivers/${key}/power-boost.json` }
export const readPowerBoostRequest = (key: string) => readJsonKey<PowerBoostRequest>(powerBoostPath(key))
export const writePowerBoostRequest = (key: string, req: Omit<PowerBoostRequest, 'createdAt'>) =>
  writeJsonKey(powerBoostPath(key), { ...req, createdAt: Date.now() } as PowerBoostRequest)

export const readConfigResult = (key: string) => readJsonKey<ConfigResult>(configResultPath(key))
export const writeConfigResult = (key: string, result: Omit<ConfigResult, 'resolvedAt'>) =>
  writeJsonKey(configResultPath(key), { ...result, resolvedAt: Date.now() } as ConfigResult)

// Mesmo padrão do canal de config.txt acima, só que carregando texto bruto
// (o conteúdo de screens1.txt) em vez de um mapa chave=valor estruturado.
export interface ScreensSnapshot {
  text:      string
  updatedAt: number
}

export interface ScreensRequest {
  reqId:     string
  auth:      string
  text:      string
  createdAt: number
}

export interface ScreensResult {
  reqId:       string
  ok:          boolean
  error?:      string
  resolvedAt:  number
}

function screensSnapshotPath(key: string) { return `sondas/receivers/${key}/screens-snapshot.json` }
function screensRequestPath(key: string) { return `sondas/receivers/${key}/screens-request.json` }
function screensResultPath(key: string) { return `sondas/receivers/${key}/screens-result.json` }

export const readScreensSnapshot = (key: string) => readJsonKey<ScreensSnapshot>(screensSnapshotPath(key))
export const writeScreensSnapshot = (key: string, text: string) =>
  writeJsonKey(screensSnapshotPath(key), { text, updatedAt: Date.now() } as ScreensSnapshot)

export const readScreensRequest = (key: string) => readJsonKey<ScreensRequest>(screensRequestPath(key))
export const writeScreensRequest = (key: string, req: Omit<ScreensRequest, 'createdAt'>) =>
  writeJsonKey(screensRequestPath(key), { ...req, createdAt: Date.now() } as ScreensRequest)
export const deleteScreensRequest = (key: string) => deleteJsonKey(screensRequestPath(key))

export const readScreensResult = (key: string) => readJsonKey<ScreensResult>(screensResultPath(key))
export const writeScreensResult = (key: string, result: Omit<ScreensResult, 'resolvedAt'>) =>
  writeJsonKey(screensResultPath(key), { ...result, resolvedAt: Date.now() } as ScreensResult)

// ---------------------------------------------------------------------------
// Registro permanente de sondas (ver app/lib/sondeRegistry.ts) — um JSON por
// ano em `sondas/sondes/{ano}.json`.

function sondeRegistryPath(year: number) { return `sondas/sondes/${year}.json` }
const RECEIVER_STATIONS_KEY = 'sondas/receiver-stations.json'

async function readJsonWithEtag<T>(key: string): Promise<{ data: T | null; etag?: string }> {
  const client = getClient()
  if (!client) return { data: null }
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: bucket(), Key: key }))
    const body = await res.Body?.transformToString()
    return { data: body ? JSON.parse(body) : null, etag: res.ETag }
  } catch (e: any) {
    if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return { data: null }
    console.error(`[R2] read(${key}) falhou:`, e)
    throw e
  }
}

/**
 * Leitura-mescla-gravação condicional (If-Match no ETag lido; If-None-Match: *
 * quando o arquivo ainda não existe). Se outra requisição gravou no meio,
 * relê e tenta de novo — sem isso, duas gravações simultâneas (várias abas,
 * mapa + painel, cron) perderiam dados uma da outra. `apply` devolve o novo
 * conteúdo ou `null` se nada mudou.
 */
async function updateJsonConditional<T>(key: string, empty: () => T, apply: (current: T) => T | null): Promise<T | null> {
  const client = getClient()
  if (!client) return null
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, etag } = await readJsonWithEtag<T>(key)
    const current = data ?? empty()
    const next = apply(current)
    if (!next) return current
    try {
      await client.send(new PutObjectCommand({
        Bucket: bucket(), Key: key,
        Body: JSON.stringify(next), ContentType: 'application/json',
        ...(etag ? { IfMatch: etag } : { IfNoneMatch: '*' }),
      }))
      return next
    } catch (e: any) {
      const status = e?.$metadata?.httpStatusCode
      if (status === 412 || status === 409) {
        await new Promise(r => setTimeout(r, 150 + Math.random() * 350))
        continue
      }
      console.error(`[R2] update(${key}) falhou:`, e)
      throw e
    }
  }
  throw new Error(`${key}: conflito de gravação persistente`)
}

export async function readSondeRegistry(year: number): Promise<SondeRegistryYear | null> {
  return (await readJsonWithEtag<SondeRegistryYear>(sondeRegistryPath(year))).data
}

export function updateSondeRegistry(
  year: number, apply: (current: SondeRegistryYear) => SondeRegistryYear | null,
): Promise<SondeRegistryYear | null> {
  return updateJsonConditional(sondeRegistryPath(year), () => ({ year, updatedAt: 0, records: {} }), apply)
}

export async function readReceiverStations(): Promise<ReceiverStationsFile | null> {
  return (await readJsonWithEtag<ReceiverStationsFile>(RECEIVER_STATIONS_KEY)).data
}

export function updateReceiverStations(
  apply: (current: ReceiverStationsFile) => ReceiverStationsFile | null,
): Promise<ReceiverStationsFile | null> {
  return updateJsonConditional(RECEIVER_STATIONS_KEY, () => ({ updatedAt: 0, stations: {} }), apply)
}

// ---------------------------------------------------------------------------
// Configurações globais do app (valem pra todos os navegadores/aparelhos) —
// ver app/lib/appSettings.ts.

export interface AppGlobalSettings {
  wyomingEnabled: boolean
  updatedAt: number
}

const APP_SETTINGS_KEY = 'sondas/app-settings.json'

export async function readAppGlobalSettings(): Promise<AppGlobalSettings | null> {
  return (await readJsonWithEtag<AppGlobalSettings>(APP_SETTINGS_KEY).catch(() => ({ data: null }))).data
}

export async function writeAppGlobalSettings(settings: AppGlobalSettings): Promise<void> {
  await updateJsonConditional<AppGlobalSettings>(APP_SETTINGS_KEY, () => settings, () => settings)
}

// ---------------------------------------------------------------------------
// Telegram: notificação de lançamento/pouso + áreas de interesse desenhadas
// no mapa de /telegram. Ver app/lib/telegramTypes.ts, app/api/telegram-*.

import type { TelegramSettings, Geofence } from './telegramTypes'

const TELEGRAM_SETTINGS_KEY = 'sondas/telegram-settings.json'

export async function readTelegramSettings(): Promise<TelegramSettings | null> {
  return (await readJsonWithEtag<TelegramSettings>(TELEGRAM_SETTINGS_KEY)).data
}

export async function writeTelegramSettings(settings: TelegramSettings): Promise<void> {
  await updateJsonConditional<TelegramSettings>(TELEGRAM_SETTINGS_KEY, () => settings, () => settings)
}

export interface GeofenceFile {
  areas: Geofence[]
  updatedAt: number
}

const GEOFENCES_KEY = 'sondas/telegram-geofences.json'

export async function readGeofences(): Promise<GeofenceFile | null> {
  return (await readJsonWithEtag<GeofenceFile>(GEOFENCES_KEY)).data
}

export async function writeGeofences(file: GeofenceFile): Promise<void> {
  await updateJsonConditional<GeofenceFile>(GEOFENCES_KEY, () => file, () => file)
}

// Dedup das notificações de lançamento/pouso: mais de uma aba com o painel
// aberto pode detectar a MESMA transição quase ao mesmo tempo (cada uma faz
// seu próprio polling) — sem isso, o mesmo evento mandaria duas mensagens no
// Telegram. Chave = "{sondeNumber}:{launch|landing}"; leitura-mescla-gravação
// condicional (mesmo padrão do registro de sondas) evita corrida entre abas.
interface NotifyStateFile {
  notified: Record<string, number> // valor = timestamp da notificação
}

const NOTIFY_STATE_KEY = 'sondas/telegram-notify-state.json'
const NOTIFY_DEDUP_MS = 24 * 60 * 60_000 // não renotifica o mesmo evento dentro de 24h
const NOTIFY_STATE_MAX_AGE_MS = 7 * 24 * 60 * 60_000 // limpeza de entradas velhas

// Retorna true se este é a 1ª vez (dentro da janela de dedup) que este evento
// é visto — quem chamar só deve mandar a mensagem no Telegram nesse caso.
export async function markNotifiedIfNew(sondeNumber: string, event: 'launch' | 'landing'): Promise<boolean> {
  const key = `${sondeNumber}:${event}`
  const now = Date.now()
  let wasNew = false
  await updateJsonConditional<NotifyStateFile>(NOTIFY_STATE_KEY, () => ({ notified: {} }), current => {
    const last = current.notified[key]
    if (last && now - last < NOTIFY_DEDUP_MS) { wasNew = false; return null }
    wasNew = true
    const notified: Record<string, number> = {}
    for (const [k, ts] of Object.entries(current.notified)) {
      if (now - ts < NOTIFY_STATE_MAX_AGE_MS) notified[k] = ts
    }
    notified[key] = now
    return { notified }
  })
  return wasNew
}

/** Desfaz markNotifiedIfNew quando o envio falhou, pra o próximo ciclo
 *  tentar de novo (mesma regra dos alertas do receptor). */
export async function unmarkNotified(sondeNumber: string, event: 'launch' | 'landing'): Promise<void> {
  const key = `${sondeNumber}:${event}`
  await updateJsonConditional<NotifyStateFile>(NOTIFY_STATE_KEY, () => ({ notified: {} }), current => {
    if (!(key in current.notified)) return null
    const notified = { ...current.notified }
    delete notified[key]
    return { notified }
  })
}

// Último quadro que cada sonda teve no receptor do usuário (ver heardFrames.ts).
export interface HeardFrame {
  serial: string
  lat: number
  lon: number
  alt: number
  atMs: number // instante do quadro (UTC)
  freq?: number
  climb?: number
  velH?: number
  heading?: number
  callsign?: string // uploader no SondeHub (sondehub.callsign do firmware)
  // Quadros ouvidos (n) nos últimos s segundos; a RS41 manda 1 por segundo.
  rate?: { n: number; s: number }
  prefix: string
}

const HEARD_FRAMES_KEY = 'sondas/receiver-last-frames.json'
const HEARD_FRAMES_MAX_AGE_MS = 24 * 60 * 60_000

export async function readHeardFrames(): Promise<Record<string, HeardFrame>> {
  const file = await readJsonWithEtag<{ frames: Record<string, HeardFrame> }>(HEARD_FRAMES_KEY).catch(() => ({ data: null }))
  return file.data?.frames ?? {}
}

export async function saveHeardFrame(h: HeardFrame): Promise<void> {
  await updateJsonConditional<{ frames: Record<string, HeardFrame> }>(HEARD_FRAMES_KEY, () => ({ frames: {} }), current => {
    if ((current.frames[h.serial]?.atMs ?? 0) >= h.atMs) return null
    const frames = Object.fromEntries(Object.entries(current.frames).filter(([, f]) => h.atMs - f.atMs < HEARD_FRAMES_MAX_AGE_MS))
    return { frames: { ...frames, [h.serial]: h } }
  })
}

// Estado dos alertas de "meu receptor" (offline / bateria baixa), checado
// pelo poller do servidor (app/lib/receiverAlerts.ts, via /api/poll) — ao
// contrário do dedup acima (evento pontual), offline/bateria são NÍVEIS: só
// interessa mandar mensagem quando o nível MUDA (entrou/saiu do estado), não
// a cada checagem — senão cada ping do cron-job.org reenviaria o mesmo aviso.
interface ReceiverAlertStateFile {
  states: Record<string, { offline?: boolean; battery?: boolean; updatedAt: number }>
}

const RECEIVER_ALERT_STATE_KEY = 'sondas/telegram-receiver-alert-state.json'
const RECEIVER_ALERT_STATE_MAX_AGE_MS = 30 * 24 * 60 * 60_000 // limpeza de receptores não vistos há muito tempo

// Atualiza o estado conhecido de um receptor e diz quais dos dois níveis
// (offline/battery) MUDARAM desde a última checagem — só esses devem gerar
// mensagem no Telegram. `offline`/`battery` undefined = não muda esse nível
// (ex.: checagem de bateria pulada por falta de leitura de tensão).
export async function updateReceiverAlertState(
  key: string,
  next: { offline?: boolean; battery?: boolean },
): Promise<{ offlineChanged: boolean; batteryChanged: boolean }> {
  const now = Date.now()
  let offlineChanged = false
  let batteryChanged = false
  await updateJsonConditional<ReceiverAlertStateFile>(RECEIVER_ALERT_STATE_KEY, () => ({ states: {} }), current => {
    const prev = current.states[key]
    offlineChanged = next.offline !== undefined && !!prev?.offline !== next.offline
    batteryChanged = next.battery !== undefined && !!prev?.battery !== next.battery
    const states: ReceiverAlertStateFile['states'] = {}
    for (const [k, s] of Object.entries(current.states)) {
      if (now - s.updatedAt < RECEIVER_ALERT_STATE_MAX_AGE_MS) states[k] = s
    }
    states[key] = {
      offline: next.offline ?? prev?.offline,
      battery: next.battery ?? prev?.battery,
      updatedAt: now,
    }
    return { states }
  })
  return { offlineChanged, batteryChanged }
}
