/**
 * Integração com o radiosondy.info: descobre a posição da radiossonda
 * registrada com o horário mais próximo IMEDIATAMENTE DEPOIS de um lançamento.
 * O endpoint export_search.php devolve GeoJSON com CORS aberto, então a busca
 * é feita direto do navegador (sem precisar de proxy no nosso servidor).
 */
import { STATUS_COLORS } from './tokens'
import { gmt3DateStr, gmt3DateWithMonthGuard, isDaytimeHour, parseUtcDateStr } from './launchUtils'
import { GMT3 } from './types'

export interface RadiosondyFeature {
  date: Date
  lat: number
  lon: number
  sondeNumber: string
  status: string
  popupContent: string
}

// Bounding box aproximada do Rio Grande do Norte — só usada como fallback
// para o startplace de Natal, cobrindo sondas que sobrevoem o estado mesmo
// fora da posição exata de Barreira do Inferno.
const NATAL_STARTPLACE = 'Barreira do Inferno Launch Center (BR)'
const RN_BOUNDS = { minLat: -7, maxLat: -4, minLon: -38, maxLon: -34 }

export interface LiveSondePosition {
  sondeNumber: string
  startplace: string
  type: string
  frequency: string
  lat: number
  lon: number
  altitude: number
  climbing: number
  speed: string
  course: string
  lastReportUtc: string
  popupContent: string
}

// Feed ao vivo (global) usado pela própria home do radiosondy.info na seção
// "Now Flying!": cada sonda em voo aparece como um par de features (LineString
// com o rastro + Point com a posição atual). Quando a sonda pousa, ela some
// deste feed — por isso presença aqui já significa "em voo agora".
export async function fetchLiveFlights(): Promise<LiveSondePosition[]> {
  const url = 'https://radiosondy.info/export/export_map.php?live_map=1'
  const res = await fetch(url, { cache: 'no-store' })
  if (!res.ok) throw new Error(`Erro ${res.status} ao consultar radiosondy.info`)
  const geojson = await res.json()

  const out: LiveSondePosition[] = []
  for (const f of geojson?.features ?? []) {
    if (f?.geometry?.type !== 'Point') continue
    const p = f.properties ?? {}
    if (typeof p.latitude !== 'number' || typeof p.longitude !== 'number') continue
    out.push({
      sondeNumber: p.id ?? '?',
      startplace: p.startplace ?? '',
      type: p.type ?? '',
      frequency: p.frequency ?? '',
      lat: p.latitude,
      lon: p.longitude,
      altitude: parseFloat(p.altitude) || 0,
      climbing: parseFloat(p.climbing) || 0,
      speed: p.speed ?? '',
      course: p.course ?? '',
      lastReportUtc: p.report ?? '',
      popupContent: p.popupContent ?? '',
    })
  }
  return out
}

/** Vento, frequência e afins do feed ao vivo, nas unidades de TodayFlight. */
export function liveFlightExtras(f: LiveSondePosition): { velH?: number; heading?: number; frequencyMHz?: number } {
  const num = (s: string) => { const v = parseFloat(s); return Number.isFinite(v) ? v : undefined }
  const kmh = num(f.speed), mhz = num(f.frequency)
  return { velH: kmh === undefined ? undefined : kmh / 3.6, heading: num(f.course), frequencyMHz: mhz && mhz > 0 ? mhz : undefined }
}

export function matchesStartplace(pos: LiveSondePosition, startplace: string): boolean {
  if (pos.startplace === startplace) return true
  if (startplace === NATAL_STARTPLACE) {
    return (
      pos.lat >= RN_BOUNDS.minLat && pos.lat <= RN_BOUNDS.maxLat &&
      pos.lon >= RN_BOUNDS.minLon && pos.lon <= RN_BOUNDS.maxLon
    )
  }
  return false
}

// true só quando o texto do startplace bate exatamente com o publicado pelo
// radiosondy.info. O fallback por bounding box (Natal/RN) em matchesStartplace
// casa QUALQUER balão passando pela região, de outro local de lançamento —
// sozinho isso não é confirmação de que Natal lançou hoje, só de que algo
// está sobrevoando o estado (ver fetchTodayFlights, que usa isto pra não
// marcar "teve voo" com esse match ainda mais fraco).
export function matchesStartplaceExact(pos: LiveSondePosition, startplace: string): boolean {
  return pos.startplace === startplace
}

// Link para o mapa de rastreamento externo do SondeHub, centrado na última
// posição conhecida da própria sonde (em voo ou já pousada) — antes este
// centro era fixo em Natal/RN, errado para qualquer outra estação/sonde.
export function sondeHubUrl(sondeNumber: string, lat: number, lon: number, mz = 10): string {
  return `https://sondehub.org/?sondehub=1#!mt=Mapnik&mz=${mz}&qm=12h&mc=${lat},${lon}&f=${sondeNumber}&q=${sondeNumber}`
}

export interface TodayFlight {
  sondeNumber: string
  altitude: number
  climbing: number
  lat: number
  lon: number
  lastReportUtc: string // "YYYY-MM-DD HH:mm:ssz", igual ao formato do feed ao vivo
  isLive: boolean // true = ainda em voo agora; false = parou de transmitir (ver flightStatus)
  // 'radiosondy' = startplace batendo exato (confiável sozinho); 'radiosondy-approx'
  // = só o fallback por bounding box da região casou (pode ser balão de outro
  // local sobrevoando a área — não confirma "teve voo" sozinho, ver LiveCard);
  // 'sondehub' = casado só por proximidade geográfica com a estação.
  source: 'radiosondy' | 'radiosondy-approx' | 'sondehub' | 'sondehub-site' | 'receptor'
  // Quem subiu o último quadro (só vem do SondeHub) e frequência — opcionais.
  lastReceiver?: string
  frequencyMHz?: number
  // Vento no último quadro (só vem do SondeHub): velocidade horizontal em m/s
  // e rumo em graus. Usados pra projetar onde a sonda chega ao chão
  // (estimateLanding) quando o sinal some ainda no ar.
  velH?: number
  heading?: number
  // Quem chama viu esta sonda descendo num ciclo anterior (o cron guarda isso
  // em memória). Separa "pousou e segue transmitindo do chão" de "ainda na
  // rampa, antes do lançamento" — os dois têm altitude baixa e vel. ~0.
  wasDescending?: boolean
}

export type FlightStatus = 'climbing' | 'descending' | 'landed' | 'signal-lost'

// isLive=false só diz "parou de transmitir", não "pousou": a sonda some do
// SondeHub quando desce abaixo do horizonte dos receptores, às vezes ainda a
// km do chão (ex.: W3770310, último frame a 1.249 m caindo a 6 m/s). Só chama
// de pousada o que tem evidência disso — recuperação registrada no
// radiosondy.info, último frame perto do chão ou já sem velocidade vertical.
// Não usa só a altitude absoluta: em estações altas (La Paz ~4.000 m) uma
// sonda no chão fica bem acima de qualquer limiar fixo.
//
// Desde 2026-12 há também o pouso ESTIMADO (estimateLanding): sonda descendo
// cujo último quadro, projetado até o chão, já deveria ter chegado lá. Cobre
// os voos noturnos em que o último receptor perde a sonda a 2-3 km (X2933059,
// X3043557 — ficavam "sinal perdido" pra sempre e o pouso nunca era avisado)
// e evita esperar os 10 min de LIVE_STALE_MS pra declarar o pouso.
export const LANDED_MAX_ALT_M = 500
const LANDED_MAX_VSPEED_MS = 1.5

// Escala de altura da densidade do ar (m). A velocidade de queda de um
// paraquedas é proporcional a 1/√densidade, e a densidade cresce ~e^(-h/H)
// pra baixo — então a sonda desacelera ao descer. Integrando dh/v(h) do
// último quadro até o chão: t = 2H/v0 · (e^(Δh/2H) − 1). Conferido contra
// voos reais de Natal (corte simulado a 3 km): erro típico de 1-2 min, quase
// sempre pra MAIS (aviso um pouco atrasado, nunca adiantado demais).
const DENSITY_SCALE_HEIGHT_M = 7238
// Abaixo disso a "descida" do último quadro é ruído de uma sonda parada.
const MIN_DESCENT_MS = LANDED_MAX_VSPEED_MS
// Acima disso de altura restante, o vento do último quadro não diz nada sobre
// o vento perto do chão: mantém a posição do último sinal em vez de projetar.
const MAX_EXTRAPOLATE_ALT_M = 6000

export interface LandingEstimate {
  /** Instante estimado do toque no chão (ms desde a época). */
  atMs: number
  /** Posição estimada do pouso (projetada pelo vento do último quadro, ou a
   *  do último sinal quando não há vento/altura demais pra projetar). */
  lat: number
  lon: number
  /** Altitude do último quadro e quantos segundos de queda faltavam. */
  fromAltitude: number
  fallSeconds: number
  /** true = a posição foi projetada; false = é a do último sinal. */
  positionProjected: boolean
  /** true = o último sinal veio acima do limiar de pouso (LANDED_MAX_ALT_M):
   *  o pouso é uma estimativa de verdade, não só o último quadro já no chão. */
  isEstimate: boolean
}

type LandingInput = Pick<TodayFlight, 'altitude' | 'climbing' | 'lat' | 'lon' | 'lastReportUtc' | 'velH' | 'heading'>

function reportMs(lastReportUtc: string): number {
  return new Date(lastReportUtc.replace(/z$/i, '').replace(' ', 'T') + 'Z').getTime()
}

function destinationPoint(lat: number, lon: number, bearingDeg: number, meters: number): [number, number] {
  const R = 6371000
  const d = meters / R, b = bearingDeg * Math.PI / 180
  const p1 = lat * Math.PI / 180, l1 = lon * Math.PI / 180
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b))
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2))
  return [p2 * 180 / Math.PI, ((l2 * 180 / Math.PI + 540) % 360) - 180]
}

/**
 * Quando e onde uma sonda em DESCIDA chega ao chão, a partir do último quadro
 * (altitude, velocidade vertical e vento). null se ela não está descendo.
 * O chão é tomado como o nível do mar: em estação alta (La Paz ~4.000 m) a
 * estimativa sai tarde, nunca cedo — e lá a regra de velocidade ~0 segue
 * pegando o pouso real.
 */
export function estimateLanding(f: LandingInput): LandingEstimate | null {
  const t0 = reportMs(f.lastReportUtc)
  if (!Number.isFinite(t0) || !Number.isFinite(f.altitude) || !Number.isFinite(f.climbing)) return null
  if (f.climbing > -MIN_DESCENT_MS) return null
  const v0 = Math.abs(f.climbing)
  const dh = Math.max(0, f.altitude)
  const H = DENSITY_SCALE_HEIGHT_M
  const fallSeconds = (2 * H / v0) * (Math.exp(dh / (2 * H)) - 1)
  const canProject = typeof f.velH === 'number' && f.velH > 0 && typeof f.heading === 'number' && dh <= MAX_EXTRAPOLATE_ALT_M
  const [lat, lon] = canProject ? destinationPoint(f.lat, f.lon, f.heading!, f.velH! * fallSeconds) : [f.lat, f.lon]
  return {
    atMs: t0 + fallSeconds * 1000,
    lat, lon,
    fromAltitude: f.altitude,
    fallSeconds,
    positionProjected: canProject,
    isEstimate: f.altitude >= LANDED_MAX_ALT_M,
  }
}

export function flightStatus(f: TodayFlight, nowMs = Date.now()): FlightStatus {
  const est = estimateLanding(f)
  const reachedGround = !!est && est.atMs <= nowMs
  if (f.isLive) {
    // Último quadro já no chão (ou a projeção dele já chegou lá): pousada sem
    // esperar os 10 min sem sinal. `wasDescending` cobre a sonda que segue
    // transmitindo do chão (vel. ~0) — sem ele, seria igual a uma na rampa.
    if (reachedGround) return 'landed'
    if (f.wasDescending && f.altitude < LANDED_MAX_ALT_M && Math.abs(f.climbing) < LANDED_MAX_VSPEED_MS) return 'landed'
    return f.climbing >= 0 ? 'climbing' : 'descending'
  }
  if (f.source === 'radiosondy') return 'landed'
  if (f.altitude < LANDED_MAX_ALT_M || Math.abs(f.climbing) < LANDED_MAX_VSPEED_MS) return 'landed'
  if (reachedGround) return 'landed'
  return 'signal-lost'
}

/** Instante do pouso pra quem precisa medir "há quanto tempo pousou": o
 *  estimado quando houver, senão o último sinal. */
export function landingTimeMs(f: TodayFlight): number {
  const est = estimateLanding(f)
  return est ? est.atMs : reportMs(f.lastReportUtc)
}

export const FLIGHT_STATUS_LABEL: Record<FlightStatus, string> = {
  climbing: 'Subindo',
  descending: 'Descendo',
  landed: 'Pousada',
  'signal-lost': 'Sinal perdido',
}

export function toReportStr(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}z`
}

// Extrai do popupContent textual (HTML) de uma feature do export_search.php
// os mesmos campos de telemetria que o feed ao vivo expõe em "properties".
export function parsePopupTelemetry(html: string): { altitude: number; climbing: number; course: string } {
  const altMatch = html.match(/Altitude:\s*(-?[\d.]+)\s*m/)
  const climbMatch = html.match(/Climbing:\s*(-?[\d.]+)\s*m\/s/)
  const courseMatch = html.match(/Course:\s*([\d.]+)/)
  return {
    altitude: altMatch ? parseFloat(altMatch[1]) : 0,
    climbing: climbMatch ? parseFloat(climbMatch[1]) : 0,
    course: courseMatch ? courseMatch[1] : '',
  }
}

// Junta o que o radiosondy.info sabe sobre a(s) sonda(s) da estação dada
// hoje: em voo agora (fetchLiveFlights) e/ou já pousadas (export_search.php
// do mês atual, filtrando pela data de recuperação). Serve de alternativa ao
// contador/status da Wyoming, que atrasa para publicar o lançamento do dia.
export async function fetchTodayFlights(todayStr: string, startplace: string): Promise<TodayFlight[]> {
  const now = new Date(Date.now() + GMT3)
  const bySondeNumber = new Map<string, TodayFlight>()

  const live = await fetchLiveFlights()
  for (const f of live) {
    if (!matchesStartplace(f, startplace)) continue
    if (gmt3DateStr(parseUtcDateStr(f.lastReportUtc)) !== todayStr) continue
    bySondeNumber.set(f.sondeNumber, {
      sondeNumber: f.sondeNumber,
      altitude: f.altitude,
      climbing: f.climbing,
      lat: f.lat,
      lon: f.lon,
      lastReportUtc: f.lastReportUtc,
      isLive: true,
      source: matchesStartplaceExact(f, startplace) ? 'radiosondy' : 'radiosondy-approx',
      ...liveFlightExtras(f),
    })
  }

  const recovered = await fetchRadiosondyFeatures(now.getUTCFullYear(), now.getUTCMonth() + 1, startplace)
  for (const f of recovered) {
    if (gmt3DateStr(f.date) !== todayStr) continue
    if (bySondeNumber.has(f.sondeNumber)) continue // já temos o dado ao vivo, mais completo
    const { altitude, climbing } = parsePopupTelemetry(f.popupContent)
    bySondeNumber.set(f.sondeNumber, {
      sondeNumber: f.sondeNumber,
      altitude,
      climbing,
      lat: f.lat,
      lon: f.lon,
      lastReportUtc: toReportStr(f.date),
      isLive: false,
      source: 'radiosondy',
    })
  }

  return [...bySondeNumber.values()]
}

export function lastDayOfMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate()
}

export function externalRadiosondyUrl(year: number, month: number, startplace: string): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const params = new URLSearchParams({
    kml: '1',
    search_limit: '1000',
    startplace,
    date_from: `${year}-${pad(month)}-01`,
    date_to: `${year}-${pad(month)}-${pad(lastDayOfMonth(year, month))}`,
  })
  return `https://radiosondy.info/maps/web_map.php?${params.toString()}`
}

// Reconstrói o instante exato do lançamento em UTC a partir dos campos do Launch
// (que guardam a data já corrigida para GMT-3, e o ajuste de virada de mês/dia).
export function launchUtcInstant(year: number, month: number, day: number, timeUtc: string, timeLocal: string): Date {
  const hourUtc = parseInt(timeUtc.slice(0, 2), 10)
  if (hourUtc === 0 && timeLocal !== '00:00') {
    // Caso normal: o -3h empurrou para o dia local anterior, então a data UTC real é +1 dia
    return new Date(Date.UTC(year, month - 1, day + 1, 0, 0, 0))
  }
  return new Date(Date.UTC(year, month - 1, day, hourUtc, 0, 0))
}

// Estações sem cobertura na Wyoming (Station.wyomingSupported === false) não
// têm horário de lançamento publicado em lugar nenhum — só o timestamp do
// ponto de posição/recuperação que o radiosondy.info registrou. Lançamentos
// de radiossonda seguem o ciclo sinótico padrão (00/06/12/18Z), então
// arredondar para baixo nessas horas aproxima razoavelmente o horário real.
export function roundToSynopticHour(date: Date): Date {
  const hour = Math.floor(date.getUTCHours() / 6) * 6
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), hour, 0, 0))
}

export interface ApproxLaunch {
  date: string
  time_local: string
  time_utc: string
  day: number
  month: number
  year: number
  source: 'radiosondy'
  approx: true
  association: 'startplace'
  // Posição já conhecida (a mesma feature usada para aproximar o horário),
  // embutida pra LaunchMap não precisar refazer o fetch+match por horário
  // exato (que não faz sentido aqui, já que o horário em si é aproximado).
  feature: RadiosondyFeature
}

// Histórico aproximado a partir do radiosondy.info, usado só para estações
// sem cobertura na Wyoming (ver Station.wyomingSupported em app/lib/stations.ts).
export async function fetchRadiosondyLaunches(year: number, month: number, startplace: string): Promise<ApproxLaunch[]> {
  const features = await fetchRadiosondyFeatures(year, month, startplace)
  const pad = (n: number) => String(n).padStart(2, '0')

  const byRoundedUtc = new Map<number, RadiosondyFeature>()
  for (const f of features) {
    const rounded = roundToSynopticHour(f.date).getTime()
    if (!byRoundedUtc.has(rounded)) byRoundedUtc.set(rounded, f)
  }

  const out: ApproxLaunch[] = []
  for (const [utcMs, feature] of byRoundedUtc) {
    const utcDate = new Date(utcMs)
    if (utcDate.getUTCFullYear() !== year || utcDate.getUTCMonth() + 1 !== month) continue

    // Mesmo cuidado de fronteira de mês usado em app/api/sounding/route.ts e
    // app/lib/sondehub.ts (ver gmt3DateWithMonthGuard): o ajuste de -3h pode
    // empurrar a data pro mês anterior. Quando isso acontece, mantém a data
    // original em UTC em vez da local.
    const localDate = gmt3DateWithMonthGuard(utcMs)
    out.push({
      date: `${localDate.getUTCFullYear()}-${pad(localDate.getUTCMonth() + 1)}-${pad(localDate.getUTCDate())}`,
      time_local: `${pad(localDate.getUTCHours())}:${pad(localDate.getUTCMinutes())}`,
      time_utc: `${pad(utcDate.getUTCHours())}:00Z`,
      day: localDate.getUTCDate(),
      month: localDate.getUTCMonth() + 1,
      year: localDate.getUTCFullYear(),
      source: 'radiosondy',
      approx: true,
      association: 'startplace',
      feature,
    })
  }
  return out
}

export async function fetchRadiosondyFeatures(year: number, month: number, startplace: string): Promise<RadiosondyFeature[]> {
  const pad = (n: number) => String(n).padStart(2, '0')
  const url = `https://radiosondy.info/export/export_search.php?kml=1&search_limit=1000&startplace=${encodeURIComponent(startplace)}&date_from=${year}-${pad(month)}-01&date_to=${year}-${pad(month)}-${pad(lastDayOfMonth(year, month))}`

  const res = await fetch(url)
  if (!res.ok) throw new Error(`Erro ${res.status} ao consultar radiosondy.info`)
  // O radiosondy.info devolve corpo vazio (200 OK, 0 bytes) em vez de um
  // GeoJSON com features=[] quando não há nenhum resultado pro filtro —
  // res.json() direto quebra ("Unexpected end of JSON input") nesse caso.
  const text = await res.text()
  const geojson = text.trim() ? JSON.parse(text) : { features: [] }

  const out: RadiosondyFeature[] = []
  for (const f of geojson?.features ?? []) {
    const coords = f?.geometry?.coordinates
    const html: string = f?.properties?.popupContent || ''
    if (!coords || !html) continue
    const dateMatch = html.match(/Date\/Time:\s*(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})z/)
    if (!dateMatch) continue
    const sondeMatch = html.match(/sondenumber=(\w+)/)
    out.push({
      date: new Date(`${dateMatch[1]}T${dateMatch[2]}Z`),
      lon: coords[0],
      lat: coords[1],
      sondeNumber: sondeMatch ? sondeMatch[1] : '?',
      status: f.properties.icon || 'UNKNOWN',
      popupContent: html,
    })
  }
  return out
}

// Janela usada em findRecoveredMatch: 4h cobre voos mais longos sem risco de
// "roubar" o pouso do lançamento seguinte (lançamentos 00Z/12Z têm 12h entre
// si; o espaço entre o primeiro pouso ~2h30 e o segundo lançamento 12h depois
// é ~9h30 — 4h fica bem dentro disso). Ampliado de 3h para 4h depois de
// observar que alguns voos duram 3h10-3h30 e ficavam fora da janela anterior.
export const MAX_MATCH_WINDOW_MS = 4 * 60 * 60 * 1000

// Janela separada para o "live check": tempo máximo desde o lançamento dentro
// do qual a sonda pode ainda estar transmitindo (feed ao vivo). Mantida em 3h
// porque após 3h o voo típico já terminou — o feed ao vivo não seria útil.
const LIVE_FLIGHT_WINDOW_MS = 3 * 60 * 60 * 1000

// Indica se um lançamento é recente o suficiente para que ainda valha a pena
// checar o feed ao vivo (sonda pode ainda estar em voo). Fora dessa janela,
// não há razão pra gastar o fetch pesado do feed ao vivo (~1MB).
export function isWithinMatchWindow(launch: Date): boolean {
  return Math.abs(Date.now() - launch.getTime()) <= LIVE_FLIGHT_WINDOW_MS
}

// Passos 1 e 2 do matching, só com as posições de recuperação já buscadas
// (sem rede): resolve a esmagadora maioria dos casos (lançamentos antigos,
// já com pouso publicado) sem precisar do feed ao vivo.
// Ambos os passos respeitam a mesma MAX_MATCH_WINDOW_MS — não só o passo 2
// (fallback), mas também o 1 ("depois do lançamento"), pra evitar pular pra
// recuperação de um lançamento seguinte se o lançamento certo nunca for
// recuperado (mesmo tipo de contaminação, só na direção contrária).
// 1. Posição de recuperação (FOUND/LOST) com horário depois do lançamento,
//    a mais próxima dentro da janela — caso normal, sempre do voo certo.
// 2. Sem isso, a recuperação mais próxima antes do lançamento, também dentro
//    da mesma janela — tolera pequena imprecisão de relógio/arredondamento
//    entre o instante calculado do lançamento e o timestamp real de pouso.
export function findRecoveredMatch(
  features: RadiosondyFeature[], launch: Date
): { feature: RadiosondyFeature; approx: boolean } | null {
  let best: RadiosondyFeature | null = null
  let bestDiff = Infinity
  for (const f of features) {
    const diff = f.date.getTime() - launch.getTime()
    if (diff >= 0 && diff <= MAX_MATCH_WINDOW_MS && diff < bestDiff) {
      bestDiff = diff
      best = f
    }
  }
  if (best) return { feature: best, approx: false }

  let bestAbs: RadiosondyFeature | null = null
  let bestAbsDiff = Infinity
  for (const f of features) {
    const diff = Math.abs(f.date.getTime() - launch.getTime())
    if (diff <= MAX_MATCH_WINDOW_MS && diff < bestAbsDiff) {
      bestAbsDiff = diff
      bestAbs = f
    }
  }
  if (bestAbs) return { feature: bestAbs, approx: true }
  return null
}

// Passo 3 (só quando o passo síncrono não achou nada e o lançamento é
// recente): sonda pode ainda estar em voo — usa a última posição conhecida
// do feed ao vivo (fetchLiveFlights) para esse startplace.
export function findLiveMatch(liveFlights: LiveSondePosition[], startplace: string): LiveSondePosition | null {
  return liveFlights.find(f => matchesStartplace(f, startplace)) ?? null
}

// Azul/vermelho/amarelo: o verde original se confundia com áreas verdes do mapa
export function statusColor(status: string): string {
  if (status === 'FOUND' || status === 'startIcon') return STATUS_COLORS.found
  if (status === 'LOST' || status === 'endIcon') return STATUS_COLORS.lost
  return STATUS_COLORS.unknown
}

// Mesma cor usada para o marcador de paraquedas (sonda ainda em voo, sem
// pouso registrado) em buildHighlightLiveBalloonIcon.
export const LIVE_COLOR = STATUS_COLORS.live

// Reaparecimento: a mesma sonda reportada depois do voo, em outro lugar. Cor
// e ícone próprios (alfinete, não o cilindro do payload) pra nunca ser lido
// como um pouso. Ver reappearance.ts.
export const REAPPEAR_COLOR = STATUS_COLORS.reappeared

export const LEGEND_ITEMS: { label: string; color: string; title?: string }[] = [
  { label: 'Encontrada', color: statusColor('FOUND') },
  { label: 'Perdida', color: statusColor('LOST') },
  { label: 'Desconhecida', color: statusColor('UNKNOWN') },
  {
    label: 'Reaparecimento', color: REAPPEAR_COLOR,
    title: 'A mesma sonda reportada de novo depois do voo, em outro lugar — alfinete ligado ao pouso original por uma linha tracejada',
  },
]

let balloonIconCounter = 0

export interface IconLabel {
  day: number // dia do mês (GMT-3)
  month?: number // mês (GMT-3), só preenchido quando o rótulo precisa diferenciar meses (mapa do ano)
  daytime: boolean // true = lançamento diurno (sol), false = noturno (lua)
}

// Converte um instante UTC no dia do mês (GMT-3) e se cai no período diurno
// (mesmo critério já usado nos badges: 06h–18h local = dia).
export function gmt3IconLabel(date: Date): IconLabel {
  const local = new Date(date.getTime() + GMT3)
  return { day: local.getUTCDate(), daytime: isDaytimeHour(local.getUTCHours()) }
}

// Mesma conversão de gmt3IconLabel, mas incluindo o mês — usado no mapa do
// ano (app/historico/YearMap.tsx), onde ícones de meses diferentes aparecem
// juntos e só o dia não basta para identificar o lançamento.
export function gmt3IconLabelWithMonth(date: Date): IconLabel {
  const local = new Date(date.getTime() + GMT3)
  return {
    day: local.getUTCDate(),
    month: local.getUTCMonth() + 1,
    daytime: isDaytimeHour(local.getUTCHours()),
  }
}

// Ícones minúsculos de sol/lua (mesmo estilo do lucide-react usado nos
// badges) embutidos como SVG cru, já que divIcon do Leaflet não renderiza
// componentes React.
function sunMoonSvgMarkup(daytime: boolean): string {
  return daytime
    ? `<svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`
    : `<svg width="9" height="9" viewBox="0 0 24 24" fill="#fff"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`
}

// Rótulo abaixo do ícone: sol/lua + dia do mês. A cor de fundo (não só o
// desenho do ícone) já diferencia dia/noite à distância — mesmas cores dos
// badges de horário no calendário (amber = diurno, indigo = noturno), só que
// como preenchimento sólido em vez de texto, pra ficar legível em miniatura.
function iconLabelMarkup(label: IconLabel): string {
  const bg = label.daytime ? '#d97706' : '#4f46e5' // amber-600 / indigo-600
  const pad = (n: number) => String(n).padStart(2, '0')
  const text = label.month ? `${pad(label.day)}/${pad(label.month)}` : String(label.day)
  return `<div style="display:flex;align-items:center;justify-content:center;gap:2px;margin-top:2px;background:${bg};border:1px solid rgba(255,255,255,0.5);border-radius:4px;padding:1px 4px;white-space:nowrap;">${sunMoonSvgMarkup(label.daytime)}<span style="color:#fff;font-size:10px;font-family:monospace;font-weight:700;line-height:1.3;">${text}</span></div>`
}

const LABEL_HEIGHT_PX = 16

// Ícone do payload (cilindro) usado pelo próprio sondehub.org, recolorido na
// cor do status via gradiente (cor -> preto) e na elipse do topo, igual ao
// SVG original deles (só troca a CSS var --dynamic-color por um gradiente
// inline, já que divIcon não herda estilo de :root da página). Usado para
// posições já recuperadas (FOUND/LOST/aproximada).
function balloonSvgMarkup(color: string, widthPx: number, heightPx: number): string {
  const gradId = `payload-grad-${balloonIconCounter++}`
  return `
    <svg width="${widthPx}" height="${heightPx}" viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg" style="filter:drop-shadow(0 1px 3px rgba(0,0,0,0.6))">
      <defs>
        <linearGradient id="${gradId}" x1="0%" y1="0%" x2="150%" y2="0%">
          <stop offset="0%" stop-color="${color}"/>
          <stop offset="100%" stop-color="black"/>
        </linearGradient>
      </defs>
      <path d="M 2 9 V 31 A 18 7 0 0 0 38 31 V 9 Z" fill="url(#${gradId})" stroke="black" stroke-width="1"/>
      <path d="M 2.5 23 V 29 A 18 7 0 0 0 37.5 29 V 23 A 18 7 0 0 1 2.5 23 Z" fill="#FFF"/>
      <ellipse cx="20" cy="9" rx="18" ry="7" fill="${color}" stroke="black" stroke-width="1"/>
    </svg>`
}

// Ícone de balão com paraquedas (mesmo modelo do sondehub.org) usado quando a
// sonda AINDA está em voo (sem pouso registrado) — distingue visualmente da
// posição já recuperada (cilindro sozinho, sem paraquedas).
function parachuteSvgMarkup(color: string, widthPx: number, heightPx: number): string {
  const n = balloonIconCounter++
  const gradId = `parachute-grad-${n}`
  const whiteGradId = `parachute-white-${n}`
  const shadowId = `parachute-shadow-${n}`
  const clipId = `parachute-clip-${n}`
  return `
    <svg width="${widthPx}" height="${heightPx}" viewBox="0 0 100 200" xmlns="http://www.w3.org/2000/svg" style="filter:drop-shadow(0 1px 3px rgba(0,0,0,0.6))">
      <defs>
        <radialGradient id="${whiteGradId}" cx="0.5" cy="0.3" fr="0.3" r="0.6">
          <stop offset="0%" style="stop-color:white"/>
          <stop offset="100%" style="stop-color:black"/>
        </radialGradient>
        <linearGradient id="${gradId}" x1="0%" y1="0%" x2="150%" y2="0%">
          <stop offset="0%" stop-color="${color}"/>
          <stop offset="100%" stop-color="black"/>
        </linearGradient>
        <filter id="${shadowId}" filterUnits="userSpaceOnUse">
          <feDropShadow dx="0" dy="0" stdDeviation="0.4" flood-color="white"/>
        </filter>
        <clipPath id="${clipId}">
          <path d="M 98 40 C 98 8 60 5 50 5 C 40 5 2 8 2 40 C 2 60 40 63 50 63 C 60 63 98 60 98 40 Z"/>
        </clipPath>
      </defs>
      <path d="M 32 154 V 176 A 18 7 0 0 0 68 176 V 154 Z" fill="url(#${gradId})" stroke="black" stroke-width="1"/>
      <path d="M 32.5 168 V 174 A 18 7 0 0 0 67.5 174 V 168 A 18 7 0 0 1 32.5 168 Z" fill="#FFF"/>
      <ellipse cx="50" cy="154" rx="18" ry="7" fill="${color}" stroke="black" stroke-width="1"/>
      <line x1="50" y1="118" x2="50" y2="154" stroke="black" stroke-width="1.5" filter="url(#${shadowId})"/>
      <line x1="50" y1="120" x2="50" y2="63" stroke="black" stroke-width="0.5" filter="url(#${shadowId})"/>
      <line x1="50" y1="120" x2="62" y2="62" stroke="black" stroke-width="0.5" filter="url(#${shadowId})"/>
      <line x1="50" y1="120" x2="38" y2="62" stroke="black" stroke-width="0.5" filter="url(#${shadowId})"/>
      <line x1="50" y1="120" x2="75" y2="60" stroke="black" stroke-width="0.5" filter="url(#${shadowId})"/>
      <line x1="50" y1="120" x2="25" y2="60" stroke="black" stroke-width="0.5" filter="url(#${shadowId})"/>
      <line x1="50" y1="120" x2="90" y2="53" stroke="black" stroke-width="0.5" filter="url(#${shadowId})"/>
      <line x1="50" y1="120" x2="10" y2="53" stroke="black" stroke-width="0.5" filter="url(#${shadowId})"/>
      <rect x="0" y="0" width="100" height="63" fill="${color}" clip-path="url(#${clipId})"/>
      <path d="M 50 65 V 12 Q 35 30 35 64 Z" clip-path="url(#${clipId})" fill="#EEE"/>
      <path d="M 22 64 Q 22 20 50 12 Q 10 20 10 64 Z" clip-path="url(#${clipId})" fill="#EEE"/>
      <path d="M 2 50 Q 8 12 50 12 Q 8 8 0 40 Z" clip-path="url(#${clipId})" fill="#EEE"/>
      <path d="M 0 22 Q 25 7 50 12 Q 30 5 5 15 Z" clip-path="url(#${clipId})" fill="#EEE"/>
      <path d="M 25 5 Q 42 7 50 12 Q 45 2 35 5 Z" clip-path="url(#${clipId})" fill="#EEE"/>
      <path d="M 50 5 V 12 Q 50 9 60 2 Z" clip-path="url(#${clipId})" fill="#EEE"/>
      <path d="M 75 5 Q 58 7 50 12 Q 70 5 95 15 Z" clip-path="url(#${clipId})" fill="#EEE"/>
      <path d="M 100 22 Q 75 7 50 12 Q 92 8 100 40 Z" clip-path="url(#${clipId})" fill="#EEE"/>
      <path d="M 98 50 Q 92 12 50 12 Q 90 20 90 64 Z" clip-path="url(#${clipId})" fill="#EEE"/>
      <path d="M 78 64 Q 78 20 50 12 Q 65 30 65 64 Z" clip-path="url(#${clipId})" fill="#EEE"/>
      <rect x="0" y="0" width="100" height="63" fill="url(#${whiteGradId})" clip-path="url(#${clipId})" opacity="0.3"/>
    </svg>`
}

/**
 * Marcador de REAPARECIMENTO: alfinete com ondas de rádio saindo dele, na cor
 * violeta. De propósito nada parecido com o cilindro do payload (pouso) nem
 * com o balão de paraquedas (em voo) — é a sonda reportada de novo, em outro
 * lugar, depois do voo, e ler isso como "pousou aqui" é justamente o erro que
 * este marcador existe pra evitar. Ver reappearance.ts.
 */
function reappearSvgMarkup(color: string, widthPx: number, heightPx: number): string {
  const n = balloonIconCounter++
  return `
    <svg width="${widthPx}" height="${heightPx}" viewBox="0 0 24 32" xmlns="http://www.w3.org/2000/svg" style="filter:drop-shadow(0 1px 3px rgba(0,0,0,0.6))">
      <defs>
        <linearGradient id="reappear-grad-${n}" x1="0%" y1="0%" x2="120%" y2="0%">
          <stop offset="0%" stop-color="${color}"/>
          <stop offset="100%" stop-color="black"/>
        </linearGradient>
      </defs>
      <path d="M12 31 C12 31 3 19.5 3 13 A9 9 0 0 1 21 13 C21 19.5 12 31 12 31 Z"
            fill="url(#reappear-grad-${n})" stroke="black" stroke-width="1.2"/>
      <circle cx="12" cy="12.5" r="2.6" fill="#FFF"/>
      <path d="M8.2 8.7 A5.4 5.4 0 0 0 8.2 16.3" fill="none" stroke="#FFF" stroke-width="1.4" stroke-linecap="round"/>
      <path d="M15.8 8.7 A5.4 5.4 0 0 1 15.8 16.3" fill="none" stroke="#FFF" stroke-width="1.4" stroke-linecap="round"/>
    </svg>`
}

// Rótulo do reaparecimento: só a data (dd/mm), em violeta. Sem sol/lua — o
// período do dia diz respeito ao lançamento, e aqui não houve lançamento.
function reappearLabelMarkup(text: string): string {
  return `<div style="display:flex;align-items:center;justify-content:center;margin-top:2px;background:${REAPPEAR_COLOR};` +
    `border:1px solid rgba(255,255,255,0.5);border-radius:4px;padding:1px 4px;white-space:nowrap;">` +
    `<span style="color:#fff;font-size:10px;font-family:monospace;font-weight:700;line-height:1.3;">${text}</span></div>`
}

export function buildReappearanceIcon(L: any, widthPx: number, dateText?: string) {
  const heightPx = Math.round(widthPx * 32 / 24)
  const svg = reappearSvgMarkup(REAPPEAR_COLOR, widthPx, heightPx)
  const labelHtml = dateText ? reappearLabelMarkup(dateText) : ''
  const labelH = dateText ? LABEL_HEIGHT_PX : 0
  return L.divIcon({
    html: `<div style="display:flex;flex-direction:column;align-items:center;width:${widthPx}px;">${svg}${labelHtml}</div>`,
    className: '',
    iconSize: [widthPx, heightPx + labelH],
    iconAnchor: [widthPx / 2, heightPx - 1], // a ponta do alfinete é o ponto
  })
}

export function buildBalloonIcon(L: any, color: string, widthPx: number, label?: IconLabel) {
  const heightPx = widthPx
  const svg = balloonSvgMarkup(color, widthPx, heightPx)
  const labelHtml = label ? iconLabelMarkup(label) : ''
  const labelH = label ? LABEL_HEIGHT_PX : 0
  const html = `<div style="display:flex;flex-direction:column;align-items:center;width:${widthPx}px;">${svg}${labelHtml}</div>`
  return L.divIcon({
    html,
    className: '',
    iconSize: [widthPx, heightPx + labelH],
    iconAnchor: [widthPx / 2, heightPx - 1],
  })
}

// Mesmo tamanho dos demais ícones, mas com um brilho pulsante (radar) por trás
// para destacar a posição mais próxima do lançamento sem distorcer o layout
export function buildHighlightBalloonIcon(L: any, color: string, widthPx: number, label?: IconLabel) {
  const heightPx = widthPx
  const svg = balloonSvgMarkup(color, widthPx, heightPx)
  const glowSize = Math.round(widthPx * 3.8)
  const glowTop = Math.round(heightPx * 0.38 - glowSize / 2)
  const glowLeft = Math.round(widthPx / 2 - glowSize / 2)
  const labelHtml = label ? iconLabelMarkup(label) : ''
  const labelH = label ? LABEL_HEIGHT_PX : 0
  const html = `
    <div style="display:flex;flex-direction:column;align-items:center;width:${widthPx}px;">
      <div style="position:relative;width:${widthPx}px;height:${heightPx}px;">
        <div class="radar-pulse-ring" style="position:absolute;left:${glowLeft}px;top:${glowTop}px;width:${glowSize}px;height:${glowSize}px;border-radius:50%;background:${color};"></div>
        ${svg}
      </div>
      ${labelHtml}
    </div>`
  return L.divIcon({
    html,
    className: '',
    iconSize: [widthPx, heightPx + labelH],
    iconAnchor: [widthPx / 2, heightPx - 1],
  })
}

// Sonda ainda em voo (sem pouso registrado): balão com paraquedas, sempre em
// destaque (é o único resultado de um findRecoveryMatch "live"). Proporção
// 1:2 (a mesma do SVG original do sondehub.org), na mesma largura-base dos
// demais ícones do mapa.
export function buildHighlightLiveBalloonIcon(L: any, color: string, widthPx: number, label?: IconLabel) {
  const heightPx = widthPx * 2
  const svg = parachuteSvgMarkup(color, widthPx, heightPx)
  const glowSize = Math.round(widthPx * 3.8)
  const glowTop = Math.round(heightPx * 0.82 - glowSize / 2)
  const glowLeft = Math.round(widthPx / 2 - glowSize / 2)
  const labelHtml = label ? iconLabelMarkup(label) : ''
  const labelH = label ? LABEL_HEIGHT_PX : 0
  const html = `
    <div style="display:flex;flex-direction:column;align-items:center;width:${widthPx}px;">
      <div style="position:relative;width:${widthPx}px;height:${heightPx}px;">
        <div class="radar-pulse-ring" style="position:absolute;left:${glowLeft}px;top:${glowTop}px;width:${glowSize}px;height:${glowSize}px;border-radius:50%;background:${color};"></div>
        ${svg}
      </div>
      ${labelHtml}
    </div>`
  return L.divIcon({
    html,
    className: '',
    iconSize: [widthPx, heightPx + labelH],
    iconAnchor: [widthPx / 2, Math.round(heightPx * 0.88)],
  })
}

/**
 * Badge de agrupamento (cluster) por pixel — vários marcadores próximos
 * demais pra este nível de zoom viram um só círculo com a contagem. Ver
 * app/lib/markerClustering.ts. Tamanho FIXO (não escala com a contagem, pra
 * não "pular" visualmente ao reagrupar) e cor tintada por quem chama:
 * neutro pra pousos, REAPPEAR_COLOR pra reaparecimentos — nunca a cor de um
 * status específico, pra não sugerir que todo o grupo tem aquele status.
 */
const CLUSTER_COLOR = '#9aa4b2' // neutro (var(--text-dim)) — grupo de pousos, sem status único

export function buildClusterIcon(L: any, count: number, color: string = CLUSTER_COLOR, sizePx = 28) {
  const text = count > 99 ? '99+' : String(count)
  const fontSize = text.length > 2 ? 10 : 11
  const html = `
    <div style="width:${sizePx}px;height:${sizePx}px;border-radius:50%;
      display:flex;align-items:center;justify-content:center;
      background:#232a35;border:2px solid ${color};
      box-shadow:0 1px 4px rgba(0,0,0,0.6);">
      <span style="color:#fff;font-size:${fontSize}px;font-family:monospace;font-weight:700;">${text}</span>
    </div>`
  return L.divIcon({
    html,
    className: '',
    iconSize: [sizePx, sizePx],
    iconAnchor: [sizePx / 2, sizePx / 2],
  })
}
