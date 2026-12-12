/**
 * Calcula voos ao vivo por estação dentro de /api/poll. Os feeds globais são
 * consultados uma vez por execução e organizados em memória para os alertas;
 * snapshots transitórios não são persistidos no R2.
 *
 * Os dois feeds globais (radiosondy "Now Flying!" e a telemetria de 12h do
 * SondeHub) são buscados UMA VEZ por execução e fatiados em memória por
 * estação — em vez do que useLiveFlights.ts faz hoje (um fetch do feed
 * inteiro por estação, repetido a cada usuário/aba).
 */
import { SOUTH_AMERICA_STATIONS, DEFAULT_STATION } from './stations'
import {
  fetchLiveFlights, fetchRadiosondyFeatures, liveFlightExtras, flightStatus, landingTimeMs, matchesStartplace, matchesStartplaceExact,
  parsePopupTelemetry, toReportStr, type TodayFlight,
} from './radiosondy'
import { filterSondeHubFlights, type SondeHubLastFrame } from './sondehub'
import { readSondeHubLastFrames } from './sondehubLive'
import { haversineKm } from './geo'
import { gmt3DateStr } from './launchUtils'
import { readTelegramSettings } from './blobStore'
import { notifyFlightEvent } from './telegramEvents'
import { findRecords } from './sondeRegistryServer'
import { splitTodayFlights } from './sondePoints'
import type { PollStationStatus } from './types'
import { DEFAULT_WATCH_RADIUS_KM } from './telegramTypes'
import { heardToFlight, readHeardFrames, withLatestHeard } from './heardFrames'
import { nowGMT3 } from './types'

function todayStr(): string {
  const d = nowGMT3()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}

export interface LiveFlightsCacheSummary {
  stations: Record<string, PollStationStatus>
  errors: number
}

export async function refreshLiveFlightsCache(): Promise<LiveFlightsCacheSummary> {
  const today = todayStr()
  const now = nowGMT3()
  const stations = SOUTH_AMERICA_STATIONS

  const summary: LiveFlightsCacheSummary = { stations: {}, errors: 0 }
  const tgSettings = await readTelegramSettings().catch(() => null)
  const watched = new Set(tgSettings?.watchedStationIds ?? [DEFAULT_STATION.id])
  const heard = await readHeardFrames()
  const radiusOf = (id: string) => tgSettings?.stationRadiusKm?.[id] ?? DEFAULT_WATCH_RADIUS_KM

  let liveFeed: Awaited<ReturnType<typeof fetchLiveFlights>> = []
  let sondeHubFrames: Map<string, SondeHubLastFrame> = new Map()
  const [radioResult, hubResult] = await Promise.allSettled([fetchLiveFlights(), readSondeHubLastFrames(onHubFrame)])
  if (radioResult.status === 'fulfilled') liveFeed = radioResult.value
  else { console.error('[liveFlightsCache] radiosondy indisponível:', radioResult.reason); summary.errors++ }
  if (hubResult.status === 'fulfilled') sondeHubFrames = hubResult.value
  else { console.error('[liveFlightsCache] SondeHub indisponível:', hubResult.reason); summary.errors++ }
  if (radioResult.status === 'rejected' && hubResult.status === 'rejected') return summary

  for (const station of stations) {
    const startplace = station.radiosondyStartplace
    try {
      const bySondeNumber = new Map<string, TodayFlight>()

      for (const f of liveFeed) {
        if (!startplace) continue
        if (!matchesStartplace(f, startplace)) continue
        if (gmt3DateStr(new Date(f.lastReportUtc)) !== today) continue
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

      for (const f of filterSondeHubFlights(sondeHubFrames, station.lat, station.lon, today)) {
        const existing = bySondeNumber.get(f.sondeNumber)
        if (!existing || f.lastReportUtc > existing.lastReportUtc) bySondeNumber.set(f.sondeNumber, f)
      }

      // Busca os já pousados (export_search.php, específico por estação) só
      // quando algo já apareceu ao vivo pra essa estação hoje — evita ~20
      // requisições extras por execução em dias sem nenhuma atividade.
      if (bySondeNumber.size > 0 && startplace) {
        const recovered = await fetchRadiosondyFeatures(now.getUTCFullYear(), now.getUTCMonth() + 1, startplace)
        for (const f of recovered) {
          if (gmt3DateStr(f.date) !== today) continue
          if (bySondeNumber.has(f.sondeNumber)) continue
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
      }

      const flights = [...bySondeNumber.values()]
      // Avisos de lançamento/pouso no Telegram sem depender do /painel aberto
      // (estações escolhidas em /telegram; o dedup em R2 evita repetir com o
      // detector do navegador). Só eventos recentes: na 1ª execução não
      // dispara aviso de algo que subiu/pousou horas atrás.
      if (watched.has(station.id)) {
        // Alcance próprio da estação (pode passar dos 300 km do cache).
        const radiusKm = radiusOf(station.id)
        const inRange = new Map<string, TodayFlight>()
        for (const f of flights) if (haversineKm(station.lat, station.lon, f.lat, f.lon) <= radiusKm) inRange.set(f.sondeNumber, f)
        for (const f of filterSondeHubFlights(sondeHubFrames, station.lat, station.lon, today, radiusKm)) {
          const existing = inRange.get(f.sondeNumber)
          if (!existing || f.lastReportUtc > existing.lastReportUtc) inRange.set(f.sondeNumber, f)
          // Feed do radiosondy.info não traz vento: completa com o do SondeHub
          // pra estimativa de pouso conseguir projetar a posição.
          else if (existing.velH === undefined && f.velH !== undefined) {
            inRange.set(f.sondeNumber, { ...existing, velH: f.velH, heading: f.heading })
          }
        }
        // Último quadro de verdade: o do receptor do usuário entra no lugar do
        // feed quando é posterior (e sozinho, se os feeds não têm a sonda).
        for (const h of Object.values(heard)) {
          const existing = inRange.get(h.serial)
          if (existing) inRange.set(h.serial, withLatestHeard(existing, h))
          else if (haversineKm(station.lat, station.lon, h.lat, h.lon) <= radiusKm) inRange.set(h.serial, heardToFlight(h))
        }
        await notifyRecentEvents(station, [...inRange.values()])
      }
      summary.stations[station.id] = {
        radiosondy: flights.filter(f => f.source.startsWith('radiosondy')).length,
        sondehub:   flights.filter(f => f.source.startsWith('sondehub')).length,
      }
    } catch (e) {
      console.error(`[liveFlightsCache] falhou pra estação ${station.id}:`, e)
      summary.errors++
    }
  }

  return summary
}

// Lançamento assim que o canal ao vivo traz a sonda subindo, sem esperar o
// ciclo. Só uma tentativa por sonda: se falhar, o ciclo do cron avisa. O POUSO
// continua só no ciclo, pra sair com o último quadro e não com um do meio da queda.
const LAUNCH_CLIMB_MS = 2
const gl = globalThis as unknown as { __sondasHubLaunchSeen?: Map<string, number> }
const hubLaunchSeen = gl.__sondasHubLaunchSeen ??= new Map<string, number>()

function onHubFrame(serial: string, frame: SondeHubLastFrame): void {
  if (frame.vel_v < LAUNCH_CLIMB_MS || hubLaunchSeen.has(serial)) return
  const now = Date.now()
  if (now - frame.reportDate.getTime() > LAUNCH_MAX_AGE_MS) return
  hubLaunchSeen.set(serial, now)
  for (const [s, at] of hubLaunchSeen) if (now - at > DESCENDING_SEEN_TTL_MS) hubLaunchSeen.delete(s)
  void notifyHubLaunch(serial, frame).catch(e => console.error('[liveFlightsCache] lançamento ao vivo falhou:', e))
}

async function notifyHubLaunch(serial: string, frame: SondeHubLastFrame): Promise<void> {
  const settings = await readTelegramSettings()
  if (!settings?.enabled) return
  const watched = new Set(settings.watchedStationIds ?? [DEFAULT_STATION.id])
  for (const station of SOUTH_AMERICA_STATIONS) {
    if (!watched.has(station.id)) continue
    const radiusKm = settings.stationRadiusKm?.[station.id] ?? DEFAULT_WATCH_RADIUS_KM
    const flights = filterSondeHubFlights(new Map([[serial, frame]]), station.lat, station.lon, todayStr(), radiusKm)
    if (flights.length > 0) await notifyRecentEvents(station, flights)
  }
}

const LAUNCH_MAX_AGE_MS = 20 * 60_000
const LANDING_MAX_AGE_MS = 3 * 60 * 60_000

function reportAgeMs(f: TodayFlight): number {
  return Date.now() - new Date(f.lastReportUtc.replace(/z$/i, '').replace(' ', 'T') + 'Z').getTime()
}

// Sondas vistas DESCENDO em algum ciclo anterior do cron (serial → quando).
// Só em memória: serve pra reconhecer "pousou e segue transmitindo do chão"
// (vel. ~0, altitude baixa) sem confundir com sonda na rampa antes do
// lançamento. Perder isto num reinício só faz esse caso voltar à regra antiga
// (pouso declarado 10 min depois do último sinal).
const DESCENDING_SEEN_TTL_MS = 12 * 60 * 60_000
const g = globalThis as unknown as { __sondasDescendingSeen?: Map<string, number> }
const descendingSeen = g.__sondasDescendingSeen ??= new Map<string, number>()

function withDescentMemory(f: TodayFlight): TodayFlight {
  const now = Date.now()
  for (const [serial, at] of descendingSeen) if (now - at > DESCENDING_SEEN_TTL_MS) descendingSeen.delete(serial)
  if (f.climbing <= -1.5) descendingSeen.set(f.sondeNumber, now)
  return descendingSeen.has(f.sondeNumber) ? { ...f, wasDescending: true } : f
}

async function notifyRecentEvents(station: { id: string; name: string; lat: number; lon: number }, flights: TodayFlight[]) {
  // Sonda velha reaparecendo (achada e religada em outro lugar) não é
  // lançamento nem pouso: o feed do radiosondy.info a devolve com a data de
  // HOJE e sem isso o cron mandava "sonda pousou" de um voo de semanas atrás
  // (X2932841, voo em 09/09/2026, reportada em 26/09). O registro no R2 é
  // quem sabe do voo original. Ver app/lib/reappearance.ts.
  const records = await findRecords(flights.map(f => f.sondeNumber)).catch(() => new Map())
  const { flights: real } = splitTodayFlights(flights, records)
  for (const raw of real) {
    const f = withDescentMemory(raw)
    const age = reportAgeMs(f)
    const status = flightStatus(f)
    let event: 'launch' | 'landing' | null = null
    // Lançamento só enquanto sobe: uma sonda já pousada (estimativa) que ainda
    // aparece "ao vivo" não pode virar aviso de lançamento atrasado.
    if (f.isLive && status !== 'landed' && age < LAUNCH_MAX_AGE_MS) event = 'launch'
    // Idade do POUSO (estimado quando o sinal sumiu no ar), não do último sinal.
    else if (status === 'landed' && Date.now() - landingTimeMs(f) < LANDING_MAX_AGE_MS) event = 'landing'
    if (!event) continue
    try {
      const r = await notifyFlightEvent({
        event, sondeNumber: f.sondeNumber, lat: f.lat, lon: f.lon, altitude: f.altitude, climbing: f.climbing,
        velH: f.velH, heading: f.heading,
        frequencyMHz: f.frequencyMHz, source: f.source, lastReceiver: f.lastReceiver, lastReportUtc: f.lastReportUtc,
        recovered: f.source === 'radiosondy' && !f.isLive,
        stationId: station.id, stationName: station.name, stationLat: station.lat, stationLon: station.lon,
      })
      if (!r.ok) console.error('[liveFlightsCache] aviso Telegram falhou:', r.error)
    } catch (e) {
      console.error('[liveFlightsCache] aviso Telegram falhou:', e)
    }
  }
}
