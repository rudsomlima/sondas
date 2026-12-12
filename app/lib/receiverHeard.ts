/**
 * Quadros vindos DIRETO do receptor do usuário (`heard` em
 * /api/receiver-report): o 1º de uma sonda nova na hora, depois um por minuto
 * em voo, a cada 10 s perto do chão e sempre que a sonda se cala.
 *  - Todos são guardados (heardFrames.ts): o aviso de pouso usa o último quadro
 *    entre o receptor e os feeds.
 *  - Sonda subindo: o aviso de lançamento sai em segundos, sem esperar o próximo
 *    ciclo do cron (/api/poll) nem o atraso dos feeds.
 *
 * Mesma regra de envio do cron: `notifyFlightEvent` com o dedup
 * `markNotifiedIfNew` (sonda+evento, 24 h), então quem chegar primeiro avisa e o
 * outro não repete. Só vale pra estações monitoradas (`watchedStationIds`) e dentro
 * do raio configurado, igual ao cron.
 */
import { readTelegramSettings } from './blobStore'
import { SOUTH_AMERICA_STATIONS, DEFAULT_STATION } from './stations'
import { DEFAULT_WATCH_RADIUS_KM } from './telegramTypes'
import { haversineKm } from './geo'
import { notifyFlightEvent } from './telegramEvents'
import { heardFields, saveHeardFrame, type HeardFrame } from './heardFrames'

const SERIAL_RE = /^[A-Za-z0-9_-]{4,20}$/
const CALLSIGN_RE = /^[A-Za-z0-9_/-]{1,20}$/
const MAX_CLOCK_SKEW_MS = 60 * 60_000
// Abaixo disso a sonda está parada (na rampa, ou no chão depois do pouso).
const MIN_LAUNCH_CLIMB_MS = 0.5

/** Valida o objeto `heard` vindo do firmware; null se algo não faz sentido. */
export function parseHeard(raw: unknown, prefix: string, now = Date.now()): HeardFrame | null {
  const o = raw as Record<string, unknown> | null
  if (!o || typeof o !== 'object') return null
  const serial = typeof o.serial === 'string' ? o.serial.trim() : ''
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  const lat = num(o.lat), lon = num(o.lon), alt = num(o.alt)
  if (!SERIAL_RE.test(serial) || lat == null || lon == null || alt == null) return null
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return null
  if (alt < -500 || alt > 60000) return null
  // Firmware antigo não manda o horário do quadro (era sempre o atual).
  const frameMs = (num(o.time) ?? 0) * 1000
  const atMs = Math.abs(frameMs - now) < MAX_CLOCK_SKEW_MS ? frameMs : now
  const n = num(o.rxn), s = num(o.rxs)
  const rate = n != null && s != null && n >= 0 && s > 0 ? { n, s } : undefined
  const callsign = typeof o.callsign === 'string' && CALLSIGN_RE.test(o.callsign.trim()) ? o.callsign.trim() : undefined
  return { serial, lat, lon, alt, atMs, freq: num(o.freq), climb: num(o.climb), velH: num(o.velh), heading: num(o.dir), callsign, rate, prefix }
}

/** Guarda o quadro e avisa o lançamento se a sonda sobe no raio de alguma
 *  estação monitorada. Nunca lança. */
export async function handleHeardSonde(h: HeardFrame): Promise<{ sent: boolean; reason?: string }> {
  try {
    await saveHeardFrame(h)
    if (typeof h.climb === 'number' && h.climb < MIN_LAUNCH_CLIMB_MS) return { sent: false, reason: 'não está subindo' }
    const settings = await readTelegramSettings()
    if (!settings?.enabled) return { sent: false, reason: 'telegram desativado' }
    const watched = settings.watchedStationIds ?? [DEFAULT_STATION.id]
    const station = SOUTH_AMERICA_STATIONS
      .filter(s => watched.includes(s.id))
      .map(s => ({ s, d: haversineKm(s.lat, s.lon, h.lat, h.lon), r: settings.stationRadiusKm?.[s.id] ?? DEFAULT_WATCH_RADIUS_KM }))
      .filter(x => x.d <= x.r)
      .sort((a, b) => a.d - b.d)[0]?.s
    if (!station) return { sent: false, reason: 'fora das estações monitoradas' }
    const r = await notifyFlightEvent({
      event: 'launch', sondeNumber: h.serial, ...heardFields(h), climbing: h.climb,
      stationId: station.id, stationName: station.name, stationLat: station.lat, stationLon: station.lon,
    })
    if (!r.ok) console.error('[receiverHeard] aviso Telegram falhou:', r.error)
    return { sent: r.ok && r.sent === true, reason: 'reason' in r ? r.reason : undefined }
  } catch (e) {
    console.error('[receiverHeard] falhou:', e)
    return { sent: false, reason: 'erro' }
  }
}
