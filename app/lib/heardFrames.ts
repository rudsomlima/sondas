/**
 * Último quadro que o receptor do usuário ouviu de cada sonda (servidor).
 *
 * O aviso de pouso tem que sair do ÚLTIMO quadro — o de menor altura —, venha
 * ele do SondeHub ou direto do receptor: perto do chão muitas vezes só uma das
 * duas fontes tem os quadros finais. O firmware manda o quadro mais recente em
 * /api/receiver-report (`heard`, ver receiverHeard.ts); aqui ele é guardado e
 * comparado com o do feed (`withLatestHeard`).
 */
import { readHeardFrames, saveHeardFrame, type HeardFrame } from './blobStore'
import { toReportStr, type TodayFlight } from './radiosondy'
import { LIVE_STALE_MS } from './sondehub'

export type { HeardFrame }
export { readHeardFrames, saveHeardFrame }

// O horário do SondeHub é o do GPS (18 s à frente do UTC) e o do receptor é
// UTC: diferenças pequenas não dizem quem é o mais recente — aí vale a altura.
const SAME_MOMENT_MS = 60_000

const reportMs = (s: string) => new Date(s.replace(/z$/i, '').replace(' ', 'T') + 'Z').getTime()

/** true = o quadro do receptor é posterior (ou, no mesmo minuto, mais baixo). */
export function isHeardLater(h: HeardFrame, atMs: number, altitude: number | undefined): boolean {
  const dt = h.atMs - atMs
  if (!Number.isFinite(atMs) || dt > SAME_MOMENT_MS) return true
  if (dt < -SAME_MOMENT_MS) return false
  if (typeof altitude !== 'number') return dt > 0
  // Subindo, o quadro mais recente é o mais ALTO.
  return (h.climb ?? 0) > 1 ? h.alt > altitude : h.alt < altitude
}

/** Os campos do quadro do receptor no formato dos feeds e das mensagens. */
export function heardFields(h: HeardFrame) {
  return {
    lat: h.lat, lon: h.lon, altitude: h.alt, climbing: h.climb ?? 0,
    velH: h.velH, heading: h.heading, frequencyMHz: h.freq,
    lastReportUtc: toReportStr(new Date(h.atMs)),
    source: 'receptor' as const, lastReceiver: h.callsign,
  }
}

export function heardToFlight(h: HeardFrame): TodayFlight {
  return { sondeNumber: h.serial, ...heardFields(h), isLive: Date.now() - h.atMs < LIVE_STALE_MS }
}

/** O voo com o quadro do receptor no lugar do quadro do feed, se for posterior. */
export function withLatestHeard(f: TodayFlight, h: HeardFrame | undefined): TodayFlight {
  if (!h || !isHeardLater(h, reportMs(f.lastReportUtc), f.altitude)) return f
  const mine = heardToFlight(h)
  return { ...f, ...mine, frequencyMHz: mine.frequencyMHz ?? f.frequencyMHz, isLive: mine.isLive || f.isLive }
}
