'use client'

import { useCallback, useEffect, useState } from 'react'
import { AppSettings, DEFAULT_SETTINGS, getSettings, setSettings } from '@/app/lib/settings'
import type { RdzConfig } from '@/app/lib/rdzConfig'

/**
 * Preferências do app ligadas ao receptor: lista de receptores, qual está ativo,
 * callsign e posição. Tudo grava na hora (localStorage), sempre a partir do que
 * está gravado — nunca do estado React, pra não sobrescrever outro trecho.
 * Trocar/cadastrar recarrega a página: todos os hooks dependem do prefix ativo.
 */
export function useReceiverList(firmwareConfig: RdzConfig | null) {
  const [settings, setState] = useState<AppSettings>(DEFAULT_SETTINGS)

  const update = useCallback((updater: (s: AppSettings) => AppSettings) => {
    const cur = getSettings()
    const next = updater(cur)
    if (next !== cur) setSettings(next)
    setState(next)
  }, [])

  const add = useCallback((prefixes: string[]) => update(s => {
    const known = new Set(s.knownReceivers.map(r => r.prefix))
    const fresh = prefixes.filter(p => !known.has(p)).map(p => ({ prefix: p, displayName: p, addedAt: Date.now() }))
    return fresh.length ? { ...s, knownReceivers: [...s.knownReceivers, ...fresh] } : s
  }), [update])

  // Auto-descoberta: todo receptor que já reportou (/api/receiver-report) entra
  // na lista sozinho.
  useEffect(() => {
    setState(getSettings())
    fetch('/api/known-receivers')
      .then(r => r.json())
      .then((d: { entries?: { prefix: string }[] }) => add((d.entries ?? []).map(e => e.prefix)))
      .catch(() => {})
  }, [add])

  // Callsign e posição têm uma fonte só: o firmware. Espelha nas preferências
  // (que o /painel usa) sempre que a config dele carrega ou muda.
  useEffect(() => {
    if (!firmwareConfig) return
    const callsign = String(firmwareConfig['sondehub.callsign'] ?? '').trim()
    const lat = parseFloat(String(firmwareConfig['rxlat'] ?? ''))
    const lon = parseFloat(String(firmwareConfig['rxlon'] ?? ''))
    const hasPosition = isFinite(lat) && isFinite(lon) && !(lat === 0 && lon === 0)
    update(s => {
      const uploaderCallsign = callsign || s.uploaderCallsign
      const homeLat = hasPosition ? lat : s.homeLat
      const homeLon = hasPosition ? lon : s.homeLon
      if (uploaderCallsign === s.uploaderCallsign && homeLat === s.homeLat && homeLon === s.homeLon) return s
      return { ...s, uploaderCallsign, homeLat, homeLon }
    })
  }, [firmwareConfig, update])

  const switchTo = (prefix: string) => {
    update(s => ({ ...s, mqttTopicPrefix: prefix }))
    window.location.reload()
  }

  return {
    settings,
    update,
    switchTo,
    /** Cadastro manual (receptor que ainda não reportou): entra na lista e vira o ativo. */
    addManually: (prefix: string) => { add([prefix]); switchTo(prefix) },
    rename: (prefix: string, displayName: string) => update(s => ({
      ...s, knownReceivers: s.knownReceivers.map(r => r.prefix === prefix ? { ...r, displayName } : r),
    })),
    /** Tira da lista local e da descoberta no servidor (senão voltaria na próxima
     *  visita). Não apaga o histórico de energia/bateria. */
    forget: (prefix: string) => {
      update(s => ({
        ...s,
        knownReceivers: s.knownReceivers.filter(r => r.prefix !== prefix),
        mqttTopicPrefix: s.mqttTopicPrefix === prefix ? '' : s.mqttTopicPrefix,
      }))
      fetch(`/api/known-receivers?prefix=${encodeURIComponent(prefix)}`, { method: 'DELETE' }).catch(() => {})
    },
  }
}
