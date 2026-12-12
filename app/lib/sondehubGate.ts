/**
 * Acesso do SERVIDOR ao SondeHub, com pausa quando ele recusa.
 *
 * Em 09/12/2026 o SondeHub passou a recusar o endereço da VM (301 pra um vídeo
 * do YouTube) e o cron seguiu insistindo ~9 vezes a cada 2 min por dois dias.
 * Recusa (redirecionar pra fora, 403, 429) agora pausa TODAS as consultas do
 * servidor: 30 min, dobrando até 12 h; a primeira resposta boa zera a pausa.
 * A identificação é sempre a do app — nunca a de um navegador.
 */
export const SONDEHUB_USER_AGENT = 'sondas-monitor/1.0'
const PAUSE_MIN_MS = 30 * 60_000
const PAUSE_MAX_MS = 12 * 60 * 60_000

interface Gate { until: number; pauseMs: number; since?: number }
const g = globalThis as unknown as { __sondehubGate?: Gate }
const gate = g.__sondehubGate ??= { until: 0, pauseMs: 0 }

const isSondeHubHost = (url: URL) => url.hostname.includes('sondehub')

function refuse(reason: string): never {
  const now = Date.now()
  if (now >= gate.until) { // respostas em paralelo contam como uma recusa só
    gate.pauseMs = Math.min(PAUSE_MAX_MS, gate.pauseMs ? gate.pauseMs * 2 : PAUSE_MIN_MS)
    gate.until = now + gate.pauseMs
    gate.since ??= now
    console.error(`[sondehub] recusou a consulta (${reason}); pausa de ${Math.round(gate.pauseMs / 60_000)} min`)
  }
  throw new Error(`sondehub.org recusou a consulta (${reason})`)
}

export async function sondeHubServerFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (Date.now() < gate.until) throw new Error('sondehub.org em pausa depois de recusar consultas')
  const headers = new Headers(init.headers)
  headers.set('User-Agent', SONDEHUB_USER_AGENT)
  let target = url
  // Segue os redirecionamentos dele mesmo (voo antigo → arquivo), não os outros.
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetch(target, { ...init, headers, redirect: 'manual' })
    // Só no 1º salto: no arquivo (S3), 403 é "não existe".
    if (hop === 0 && (res.status === 403 || res.status === 429)) refuse(`HTTP ${res.status}`)
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
    if (!location) {
      if (res.ok) { gate.pauseMs = 0; gate.since = undefined }
      return res
    }
    const next = new URL(location, target)
    if (!isSondeHubHost(next)) refuse(`redirecionou para ${next.hostname}`)
    target = next.href
  }
  throw new Error('sondehub.org: redirecionamentos demais')
}

/** Estado da pausa, pro diagnóstico em /api/sonde-registry/status. */
export function sondeHubGateStatus(): { paused: boolean; until?: number; since?: number } {
  return { paused: Date.now() < gate.until, until: gate.until || undefined, since: gate.since }
}
