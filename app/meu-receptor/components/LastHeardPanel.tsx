'use client'

import { useEffect, useState } from 'react'
import { Radio } from 'lucide-react'
import type { HeardFrame } from '@/app/lib/blobStore'
import { PanelTitle } from './Collapsible'

const POLL_MS = 15_000
const LIVE_MS = 3 * 60_000
const MIN_RATE_SECONDS = 5 // menos que isso a taxa não diz nada

function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (s < 90) return `há ${s} s`
  if (s < 90 * 60) return `há ${Math.round(s / 60)} min`
  return `há ${Math.round(s / 3600)} h`
}

/** Sondas ouvidas nas últimas 24 h direto do receptor (sem passar pelo
 *  SondeHub): último quadro e quanto dos quadros transmitidos foi ouvido. */
export default function LastHeardPanel({ receiverKey }: { receiverKey: string }) {
  const [frames, setFrames] = useState<HeardFrame[] | null>(null)

  useEffect(() => {
    let cancelled = false
    const poll = () => {
      if (document.hidden) return
      fetch(`/api/receiver-heard?receiver=${encodeURIComponent(receiverKey)}`)
        .then(r => r.json())
        .then(d => { if (!cancelled && Array.isArray(d.frames)) setFrames(d.frames) })
        .catch(() => {})
    }
    poll()
    const id = setInterval(poll, POLL_MS)
    document.addEventListener('visibilitychange', poll)
    return () => { cancelled = true; clearInterval(id); document.removeEventListener('visibilitychange', poll) }
  }, [receiverKey])

  return (
    <div className="panel p-5 mb-6">
      <PanelTitle className="mb-3" icon={<Radio size={14} className="text-blue-400" />}>
        Sondas ouvidas (24 h)
      </PanelTitle>
      {!frames?.length ? (
        <p className="text-xs text-faint">{frames ? 'Nenhuma sonda ouvida nas últimas 24 h.' : 'Carregando…'}</p>
      ) : (
        <ul className="space-y-2">
          {frames.map(f => {
            const live = Date.now() - f.atMs < LIVE_MS
            const pct = f.rate && f.rate.s >= MIN_RATE_SECONDS ? Math.min(100, Math.round(f.rate.n / f.rate.s * 100)) : null
            return (
              <li key={f.serial} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs border border-border rounded-md px-3 py-2">
                <span className="mono text-white font-semibold">{f.serial}</span>
                <span className={live ? 'text-emerald-400' : 'text-dim'}>{ago(f.atMs)}</span>
                <span className="text-dim">último quadro a <span className="mono text-white">{Math.round(f.alt).toLocaleString('pt-BR')} m</span></span>
                {f.freq != null && <span className="mono text-dim">{f.freq.toFixed(3)} MHz</span>}
                {pct != null && (
                  <span className="text-dim ml-auto" title={`${f.rate!.n} quadros em ${f.rate!.s} s (a sonda manda 1 por segundo)`}>
                    recepção <span className="mono text-white">{pct}%</span>
                  </span>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
