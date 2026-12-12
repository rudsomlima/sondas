/**
 * Registro permanente de sondas no R2 — tudo que qualquer fonte já disse
 * sobre uma sonda, guardado pra sempre e mesclado de forma aditiva.
 *
 * Por quê: as fontes externas esquecem. O feed ao vivo do SondeHub só guarda
 * uns poucos dias de quadros por uploader, o radiosondy.info às vezes não tem
 * a sonda, e a busca por área do SondeHub é inconsistente. O que o app viu uma
 * vez fica aqui, e os mapas usam isto pra completar o que a fonte não devolve
 * mais — com o tempo o registro fica mais completo que qualquer fonte sozinha.
 *
 * Armazenamento: `sondas/sondes/{ano}.json` → `{ year, updatedAt, records }`,
 * uma entrada por serial (o serial é único no mundo, não depende de estação).
 * O ano é o do primeiro dado conhecido da sonda (ver `recordYear`).
 *
 * Módulo puro (sem rede, sem R2): tipos, mesclagem e conversões.
 */
import {
  REAPPEAR_GAP_MS, isReappearanceOf, mergeReappearances, reappearanceFrom, splitLanding, withLanding,
  type Reappearance,
} from './reappearance'

export type SondeRecordSource =
  | 'radiosondy-archive'  // página sonde_archive.php (status, receptores, 1º/último quadro)
  | 'radiosondy-live'     // sonde.php (voo em andamento: receptores e quem ouviu o último quadro)
  | 'radiosondy-data'     // CSV do "Get Data" (estação de cada quadro)
  | 'radiosondy-search'   // export_search.php (último ponto + status)
  | 'sondehub-telemetry'  // /sonde/{serial} (quadros por uploader)
  | 'sondehub-recent'     // /sondes (último quadro de cada sonda)
  | 'sondehub-archive'    // arquivo S3 do SondeHub
  | 'sondehub-recovered'  // /recovered (quem achou a sonda)
  | 'app'                 // visto pelo app sem fonte mais específica

export interface RegistryPosition {
  lat: number
  lon: number
  alt?: number
  at?: string // ISO UTC
}

export interface ReceiverStat {
  callsign: string
  frames?: number
  firstAt?: string // ISO UTC
  lastAt?: string  // ISO UTC
}

// Estatísticas do voo, calculadas no enriquecimento a partir da trilha
// inteira (CSV do radiosondy.info ou telemetria do SondeHub) — alimentam a
// página de Análises. `complete` = a trilha começa perto do chão (senão
// duração/deriva ficam subestimadas: a janela da fonte pode começar no meio).
export interface RegistryFlight {
  burstAltM: number
  durationMin?: number
  distanceKm?: number
  bearingDeg?: number
  ascentRateMs?: number
  descentRateMs?: number
  points: number
  complete: boolean
  source: 'radiosondy-data' | 'sondehub-telemetry'
}

export interface SondeRecord {
  serial: string
  // A MESMA sonda reportada de novo depois do voo, em outro lugar (achada e
  // religada). `lastPos`/`lastFrameUtc` continuam sendo o POUSO — estes são
  // episódios à parte, ligados a ele. Ver reappearance.ts.
  reappearances?: Reappearance[]
  type?: string
  frequencyMHz?: number
  launchSite?: string
  // Estações (id Wyoming) em cujos mapas a sonda já apareceu — é por aqui que
  // o registro vira fonte de pontos de um mapa, sem adivinhar por geografia.
  stations?: string[]
  firstFrameUtc?: string // ISO UTC — "lançamento" exibido pelo app
  lastFrameUtc?: string  // ISO UTC
  launchPos?: RegistryPosition
  lastPos?: RegistryPosition // último ponto conhecido (pouso ou perda de sinal)
  maxAltM?: number
  status?: string // FOUND / LOST / UNKNOWN
  recoveredBy?: string
  recoveryNote?: string
  recoveredAt?: string
  recoveryPos?: RegistryPosition // onde foi achada (relato de recuperação)
  receivers?: ReceiverStat[] // quem participou da recepção
  lastReceiver?: string      // de quem foi o último sinal recebido
  lastReceiverAt?: string
  frames?: number
  // A telemetria do SondeHub já foi lida capturando a posição de cada estação
  // receptora (receiverStations.ts). Registros antigos, de antes disso, são
  // relidos uma vez só pra desenhar as estações nos mapas.
  stationsCaptured?: boolean
  flight?: RegistryFlight
  // Versão do enriquecimento que gerou o registro (ENRICH_VERSION). Quando o
  // app passa a extrair algo novo das fontes, sobe a versão e os registros
  // antigos são relidos UMA vez, sem esperar a regra de 24 h.
  enrichVersion?: number
  sources: SondeRecordSource[]
  // Última tentativa de consulta pesada por fonte (epoch ms) — evita rebaixar
  // 1-2 MB a cada visita. Ver needsEnrichment.
  checked?: Partial<Record<'radiosondy' | 'sondehub' | 'recovered', number>>
  updatedAt: number
}

export interface SondeRegistryYear {
  year: number
  updatedAt: number
  records: Record<string, SondeRecord>
}

// ---------------------------------------------------------------------------

export function toIsoUtc(value: string | number | Date | undefined | null): string | undefined {
  if (value == null || value === '') return undefined
  let d: Date
  if (value instanceof Date) d = value
  else if (typeof value === 'number') d = new Date(value)
  else {
    // "YYYY-MM-DD HH:mm:ss[z]" (radiosondy) e ISO (SondeHub)
    const s = value.trim()
    d = /[zZ]$|[+-]\d\d:?\d\d$/.test(s) && s.includes('T')
      ? new Date(s)
      : new Date(s.replace(' ', 'T').replace(/z$/i, '') + 'Z')
  }
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function ms(iso: string | undefined): number {
  if (!iso) return NaN
  return new Date(iso).getTime()
}

/** Ano ao qual a sonda pertence no registro (primeiro dado conhecido). */
export function recordYear(r: Pick<SondeRecord, 'firstFrameUtc' | 'lastFrameUtc' | 'lastPos'>): number | null {
  const ref = r.firstFrameUtc ?? r.lastFrameUtc ?? r.lastPos?.at
  const t = ms(ref)
  return Number.isFinite(t) ? new Date(t).getUTCFullYear() : null
}

function union<T>(a: T[] | undefined, b: T[] | undefined): T[] | undefined {
  if (!a?.length) return b?.length ? [...b] : undefined
  if (!b?.length) return [...a]
  return [...new Set([...a, ...b])]
}

function earliest(a?: string, b?: string): string | undefined {
  if (!a) return b
  if (!b) return a
  return ms(a) <= ms(b) ? a : b
}

function latest(a?: string, b?: string): string | undefined {
  if (!a) return b
  if (!b) return a
  return ms(a) >= ms(b) ? a : b
}

function mergeReceivers(a?: ReceiverStat[], b?: ReceiverStat[]): ReceiverStat[] | undefined {
  if (!a?.length && !b?.length) return undefined
  const byCall = new Map<string, ReceiverStat>()
  for (const r of [...(a ?? []), ...(b ?? [])]) {
    const key = r.callsign.trim().toUpperCase()
    if (!key) continue
    const prev = byCall.get(key)
    if (!prev) { byCall.set(key, { ...r, callsign: r.callsign.trim() }); continue }
    byCall.set(key, {
      callsign: prev.callsign,
      // Fontes diferentes contam quadros diferentes (radiosondy via APRS,
      // SondeHub deduplicado): fica a maior contagem, nunca a soma.
      frames: Math.max(prev.frames ?? 0, r.frames ?? 0) || undefined,
      firstAt: earliest(prev.firstAt, r.firstAt),
      lastAt: latest(prev.lastAt, r.lastAt),
    })
  }
  return [...byCall.values()].sort((x, y) => (y.frames ?? 0) - (x.frames ?? 0) || x.callsign.localeCompare(y.callsign))
}

const STATUS_RANK: Record<string, number> = { FOUND: 3, LOST: 2, UNKNOWN: 1 }

// Trilha completa vence a truncada; entre iguais, a com mais pontos.
function betterFlight(a?: RegistryFlight, b?: RegistryFlight): RegistryFlight | undefined {
  if (!a) return b
  if (!b) return a
  if (a.complete !== b.complete) return a.complete ? a : b
  return b.points > a.points ? b : a
}

// Um voo não dura mais que isto: além daqui, um instante não pertence a ele.
// Serve pra não aceitar um "pouso" datado de semanas depois do 1º quadro.
const MAX_FLIGHT_MS = 12 * 3600_000

/**
 * Conserta, NA LEITURA, um registro gravado antes da regra de reaparecimentos
 * (ou por um navegador antigo): `lastPos` guardando um reporte posterior ao
 * voo no lugar do pouso. Caso real: X2932841 ficou com a posição de 26/09 no
 * lugar do pouso de 09/09 — e todo consumidor (mapas, histórico, análises)
 * lia o registro como está, sem esperar o enriquecimento reler a fonte.
 *
 * A âncora é a posição do RELATO DE RECUPERAÇÃO (quem achou a sonda disse
 * onde): ela nunca é contaminada por um reporte posterior. Sem relato de
 * recuperação não há como afirmar nada, e o registro passa intacto — o
 * enriquecimento conserta quando reler a fonte.
 */
export function normalizeRecord(r: SondeRecord): SondeRecord {
  const rec = r.recoveryPos
  if (r.status !== 'FOUND' || !rec || !r.lastPos?.at) return r
  // Instante do pouso: o do relato de recuperação — mas nunca um que caia
  // fora da duração possível do voo (relato registrado semanas depois
  // jogaria a sonda pro mês errado, que é justamente o que se quer evitar).
  let at = rec.at ?? r.recoveredAt ?? r.firstFrameUtc
  const first = ms(r.firstFrameUtc)
  if (Number.isFinite(first) && (!at || ms(at) - first > MAX_FLIGHT_MS)) at = r.firstFrameUtc
  if (!at) return r
  const landing = { lat: rec.lat, lon: rec.lon, at }
  const last = { lat: r.lastPos.lat, lon: r.lastPos.lon, at: r.lastPos.at }
  if (!isReappearanceOf(landing, last)) return r
  const moved = reappearanceFrom(landing, {
    lat: last.lat, lon: last.lon, alt: r.lastPos.alt, at: last.at, receiver: r.lastReceiver,
  })
  // O receptor do último sinal era o do reaparecimento: vai junto com ele, e
  // o "último sinal" do voo volta a ser quem fechou a recepção do voo — em vez
  // de sumir e deixar o cartão sem essa linha.
  const receiverMoved = ms(r.lastReceiverAt) >= ms(last.at) - 60_000
  const receivers = trimReceiversToFlight(r.receivers, at)
  const flightLast = lastFlightReceiver(receivers)
  return {
    ...r,
    lastPos: { lat: rec.lat, lon: rec.lon, alt: rec.alt, at },
    lastFrameUtc: at,
    lastReceiver: receiverMoved ? flightLast?.callsign : r.lastReceiver,
    lastReceiverAt: receiverMoved ? flightLast?.lastAt : r.lastReceiverAt,
    receivers,
    reappearances: withLanding(landing, mergeReappearances(r.reappearances, [moved])),
  }
}

/** Quem ouviu a sonda por último dentro do voo. */
function lastFlightReceiver(receivers: ReceiverStat[] | undefined): ReceiverStat | undefined {
  let best: ReceiverStat | undefined
  for (const x of receivers ?? []) {
    if (!x.lastAt) continue
    if (!best || ms(x.lastAt) > ms(best.lastAt)) best = x
  }
  return best
}

/**
 * Tira da recepção do VOO o que só ouviu a sonda depois do pouso. Quem começou
 * a receber depois do pouso (a sonda foi recuperada e seguiu transmitindo em
 * terra por dias — caso real: PS7BL aparecia com 638 quadros da X2932841
 * "desde 20/09", nove dias depois do voo) não participou do voo e sai da
 * lista; quem já recebia antes fica, com o último sinal limitado ao pouso.
 */
function trimReceiversToFlight(receivers: ReceiverStat[] | undefined, landingAt: string): ReceiverStat[] | undefined {
  if (!receivers?.length) return receivers
  const end = ms(landingAt)
  if (!Number.isFinite(end)) return receivers
  let changed = false
  const out: ReceiverStat[] = []
  for (const x of receivers) {
    if (Number.isFinite(ms(x.firstAt)) && ms(x.firstAt) > end) { changed = true; continue }
    if (Number.isFinite(ms(x.lastAt)) && ms(x.lastAt) > end) { out.push({ ...x, lastAt: landingAt }); changed = true; continue }
    out.push(x)
  }
  return changed ? (out.length ? out : undefined) : receivers
}

/**
 * Das duas cópias de `lastPos`, qual é o pouso — e o que sobra vira
 * reaparecimento em vez de sobrescrever o pouso.
 *
 * Vale nas duas direções de propósito: a cópia JÁ GRAVADA no R2 pode ser um
 * reaparecimento registrado como pouso antes desta regra existir (X2932841
 * ficou com a posição de 26/09 no lugar do pouso de 09/09), e o
 * enriquecimento reler a fonte tem que conseguir devolver o pouso ao lugar.
 */
function landingOf(a: SondeRecord, b: SondeRecord): { pos?: RegistryPosition; extra?: Reappearance } {
  if (!a.lastPos || !a.lastPos.at) return { pos: b.lastPos ?? a.lastPos }
  if (!b.lastPos || !b.lastPos.at) return { pos: a.lastPos }
  const { landing, reappeared } = splitLanding(
    { ...a.lastPos, at: a.lastPos.at }, { ...b.lastPos, at: b.lastPos.at },
  )
  return {
    pos: landing,
    extra: reappeared
      ? reappearanceFrom(landing, { lat: reappeared.lat, lon: reappeared.lon, alt: reappeared.alt, at: reappeared.at })
      : undefined,
  }
}

/**
 * Mescla aditiva: nunca apaga um dado conhecido por falta dele na outra cópia.
 * Primeiro quadro = o mais antigo; posição/último quadro = o POUSO (um reporte
 * posterior e distante vira reaparecimento, não pouso novo); status FOUND >
 * LOST > UNKNOWN; receptores = união.
 */
export function mergeSondeRecords(a: SondeRecord | undefined, b: SondeRecord): SondeRecord {
  if (!a) {
    const copy = { ...b, sources: [...(b.sources ?? [])] }
    copy.reappearances = withLanding(b.lastPos?.at ? { ...b.lastPos, at: b.lastPos.at } : undefined, b.reappearances)
    return normalizeRecord(copy)
  }
  a = normalizeRecord(a)
  b = normalizeRecord(b)
  const landing = landingOf(a, b)
  // "Último sinal" é o do VOO: um receptor que ouviu a sonda num
  // reaparecimento fica registrado no próprio reaparecimento, não aqui.
  const receiverFromB = !!b.lastReceiver && (!a.lastReceiver || ms(b.lastReceiverAt) > ms(a.lastReceiverAt))
  // O último quadro do voo é o pouso. Um "Last Frame" posterior ao pouso (a
  // página de arquivo do radiosondy.info informa o quadro mais recente de
  // todos, inclusive de um reaparecimento, e sem coordenada) não pode virar o
  // fim do voo — senão a sonda muda de dia/mês em todo o app.
  const landingAt = landing.pos?.at
  const latestFrame = latest(a.lastFrameUtc, b.lastFrameUtc)
  const lastFrameUtc = landingAt && ms(latestFrame) > ms(landingAt) + REAPPEAR_GAP_MS ? landingAt : latestFrame
  const statusA = a.status ?? 'UNKNOWN'
  const statusB = b.status ?? 'UNKNOWN'
  const statusWinner = (STATUS_RANK[statusB] ?? 0) > (STATUS_RANK[statusA] ?? 0) ? b : a
  return {
    serial: a.serial,
    type: a.type ?? b.type,
    frequencyMHz: a.frequencyMHz ?? b.frequencyMHz,
    launchSite: a.launchSite ?? b.launchSite,
    stations: union(a.stations, b.stations),
    firstFrameUtc: earliest(a.firstFrameUtc, b.firstFrameUtc),
    lastFrameUtc,
    launchPos: (a.launchPos && b.launchPos)
      ? (ms(b.launchPos.at) < ms(a.launchPos.at) ? b.launchPos : a.launchPos)
      : a.launchPos ?? b.launchPos,
    lastPos: landing.pos,
    reappearances: withLanding(
      landing.pos?.at ? { ...landing.pos, at: landing.pos.at } : undefined,
      mergeReappearances(mergeReappearances(a.reappearances, b.reappearances), landing.extra ? [landing.extra] : undefined),
    ),
    maxAltM: Math.max(a.maxAltM ?? 0, b.maxAltM ?? 0) || undefined,
    status: statusWinner.status ?? a.status ?? b.status,
    // Relato de recuperação acompanha o status vencedor; senão, qualquer um.
    recoveredBy: statusWinner.recoveredBy ?? a.recoveredBy ?? b.recoveredBy,
    recoveryNote: statusWinner.recoveryNote ?? a.recoveryNote ?? b.recoveryNote,
    recoveredAt: statusWinner.recoveredAt ?? a.recoveredAt ?? b.recoveredAt,
    recoveryPos: statusWinner.recoveryPos ?? a.recoveryPos ?? b.recoveryPos,
    receivers: mergeReceivers(a.receivers, b.receivers),
    ...(() => {
      const call = receiverFromB ? b.lastReceiver : a.lastReceiver ?? b.lastReceiver
      const at = receiverFromB ? b.lastReceiverAt : a.lastReceiverAt ?? b.lastReceiverAt
      const afterLanding = !!landingAt && ms(at) > ms(landingAt) + REAPPEAR_GAP_MS
      const fallbackCall = receiverFromB ? a.lastReceiver : b.lastReceiver
      const fallbackAt = receiverFromB ? a.lastReceiverAt : b.lastReceiverAt
      return afterLanding
        ? { lastReceiver: fallbackCall, lastReceiverAt: fallbackCall ? fallbackAt : undefined }
        : { lastReceiver: call, lastReceiverAt: at }
    })(),
    frames: Math.max(a.frames ?? 0, b.frames ?? 0) || undefined,
    stationsCaptured: a.stationsCaptured || b.stationsCaptured || undefined,
    flight: betterFlight(a.flight, b.flight),
    enrichVersion: Math.max(a.enrichVersion ?? 0, b.enrichVersion ?? 0) || undefined,
    sources: union(a.sources, b.sources) ?? [],
    checked: { ...a.checked, ...b.checked },
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
  }
}

/** Igualdade de conteúdo (ignora updatedAt) — pra não regravar o R2 à toa. */
export function sameRecord(a: SondeRecord | undefined, b: SondeRecord): boolean {
  if (!a) return false
  const strip = (r: SondeRecord) => JSON.stringify({ ...r, updatedAt: 0 })
  return strip(a) === strip(b)
}

// ---------------------------------------------------------------------------
// Validação de entrada (POST do navegador): só campos conhecidos, tamanhos
// limitados. O app não tem login — isto impede lixo, não um atacante decidido.

const SERIAL_RE = /^[A-Za-z0-9_-]{3,20}$/
const CALLSIGN_RE = /^[A-Za-z0-9/_ .-]{2,40}$/

function str(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

function pos(v: unknown): RegistryPosition | undefined {
  if (!v || typeof v !== 'object') return undefined
  const p = v as Record<string, unknown>
  const lat = num(p.lat), lon = num(p.lon)
  if (lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined
  return { lat, lon, alt: num(p.alt), at: toIsoUtc(str(p.at, 40)) }
}

export function sanitizeRecord(input: unknown): SondeRecord | null {
  if (!input || typeof input !== 'object') return null
  const r = input as Record<string, unknown>
  const serial = str(r.serial, 20)
  if (!serial || !SERIAL_RE.test(serial)) return null
  const receivers = Array.isArray(r.receivers)
    ? r.receivers.slice(0, 40).flatMap(x => {
        const o = (typeof x === 'string' ? { callsign: x } : x) as Record<string, unknown>
        const callsign = str(o?.callsign, 40)
        if (!callsign || !CALLSIGN_RE.test(callsign)) return []
        return [{ callsign, frames: num(o.frames), firstAt: toIsoUtc(str(o.firstAt, 40)), lastAt: toIsoUtc(str(o.lastAt, 40)) }]
      })
    : undefined
  const lastReceiver = str(r.lastReceiver, 40)
  const status = str(r.status, 10)?.toUpperCase()
  return {
    serial,
    type: str(r.type, 20),
    frequencyMHz: num(r.frequencyMHz),
    launchSite: str(r.launchSite, 120),
    stations: Array.isArray(r.stations)
      ? r.stations.slice(0, 10).flatMap(s => (typeof s === 'string' && /^[A-Za-z0-9_-]{1,20}$/.test(s) ? [s] : []))
      : undefined,
    firstFrameUtc: toIsoUtc(str(r.firstFrameUtc, 40)),
    lastFrameUtc: toIsoUtc(str(r.lastFrameUtc, 40)),
    launchPos: pos(r.launchPos),
    lastPos: pos(r.lastPos),
    maxAltM: num(r.maxAltM),
    status: status && STATUS_RANK[status] ? status : undefined,
    recoveredBy: str(r.recoveredBy, 60),
    recoveryNote: str(r.recoveryNote, 500),
    recoveredAt: toIsoUtc(str(r.recoveredAt, 40)),
    recoveryPos: pos(r.recoveryPos),
    reappearances: Array.isArray(r.reappearances)
      ? r.reappearances.slice(0, 20).flatMap(x => {
          const p = pos(x)
          const at = p?.at
          if (!p || !at) return []
          const call = str((x as Record<string, unknown>)?.receiver, 40)
          return [{
            lat: p.lat, lon: p.lon, alt: p.alt, at,
            receiver: call && CALLSIGN_RE.test(call) ? call : undefined,
            frames: num((x as Record<string, unknown>)?.frames),
          }]
        })
      : undefined,
    receivers: receivers?.length ? receivers : undefined,
    lastReceiver: lastReceiver && CALLSIGN_RE.test(lastReceiver) ? lastReceiver : undefined,
    lastReceiverAt: toIsoUtc(str(r.lastReceiverAt, 40)),
    frames: num(r.frames),
    // Navegador só declara o que viu; fontes "pesadas" são marcadas pelo servidor.
    sources: ['app'],
    updatedAt: Date.now(),
  }
}

// ---------------------------------------------------------------------------

const HOUR = 3600_000
const RECENT_FLIGHT_MS = 6 * HOUR
// 2 = dados de voo (estouro/duração/deriva) + só o trecho principal do voo.
// 3 = reaparecimentos guardados à parte, com o pouso original preservado
//     (registros gravados antes disso podem ter um reaparecimento no lugar do
//     pouso — a releitura devolve cada um ao seu lugar).
export const ENRICH_VERSION = 3

/**
 * O que ainda vale consultar nas fontes pesadas pra este registro. Voo
 * encerrado com receptores conhecidos não muda mais; o relato de recuperação
 * pode chegar dias depois, então é reconsultado por 30 dias.
 */
export function needsEnrichment(r: SondeRecord | undefined, now = Date.now()): { radiosondy: boolean; sondehub: boolean; recovered: boolean } {
  const last = ms(r?.lastFrameUtc ?? r?.lastPos?.at)
  const recent = !Number.isFinite(last) || now - last < RECENT_FLIGHT_MS
  const retry = (checkedAt: number | undefined, freshMs: number) => !checkedAt || now - checkedAt > freshMs
  const hasReceivers = !!r?.receivers?.length && !!r?.lastReceiver
  const hasFirst = !!r?.firstFrameUtc
  // Registros de antes dos dados de voo existirem são relidos uma vez.
  const hasFlight = !!r?.flight
  // Voo antigo que a fonte já disse não conhecer (consultada, sem dados):
  // não vai aparecer lá depois de uma semana — para de perguntar.
  const oldFlight = !recent && Number.isFinite(last) && now - last > 7 * 24 * HOUR
  const radiosondyGaveUp = oldFlight && !!r?.checked?.radiosondy && !r.sources.includes('radiosondy-archive')
  const sondehubGaveUp = oldFlight && !!r?.checked?.sondehub && !r.sources.includes('sondehub-telemetry')
  // Registro de versão antiga: relê as fontes que ele tem, uma vez só.
  const outdated = !!r && (r.enrichVersion ?? 0) < ENRICH_VERSION
  if (outdated && !recent) {
    return {
      radiosondy: !radiosondyGaveUp,
      sondehub: !sondehubGaveUp,
      recovered: r.status !== 'FOUND' && retry(r.checked?.recovered, 6 * HOUR),
    }
  }
  return {
    radiosondy: recent ? retry(r?.checked?.radiosondy, 10 * 60_000)
      : !radiosondyGaveUp && !(hasReceivers && hasFirst && hasFlight && r?.sources.includes('radiosondy-data')) &&
        retry(r?.checked?.radiosondy, 24 * HOUR),
    // O /sonde/{serial} do SondeHub guarda o voo inteiro, com o uploader de
    // cada quadro, por meses (conferido em 2026-09 com voos de janeiro).
    sondehub: recent ? retry(r?.checked?.sondehub, 10 * 60_000)
      : !sondehubGaveUp && !(hasReceivers && hasFlight && r?.sources.includes('sondehub-telemetry') && r?.stationsCaptured) &&
        retry(r?.checked?.sondehub, 24 * HOUR),
    recovered: r?.status !== 'FOUND' && (!Number.isFinite(last) || now - last < 30 * 24 * HOUR) &&
      retry(r?.checked?.recovered, 6 * HOUR),
  }
}
