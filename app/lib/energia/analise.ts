/**
 * Junta leituras e avisos do receptor: a cada registro, em que fase o receptor
 * estava, e quanto consumiu em cada uma. Sem acesso a disco.
 */
import { cadaRegistro, type Bloco } from './protocolo'

export const FASES = ['voo', 'pleno', 'economico', 'silencioso', 'pulsado', 'cochilo', 'rajada', 'envio', 'sono', 'ligando', 'sem_aviso'] as const
export type Fase = typeof FASES[number]
export const FASE_LABEL: Record<Fase, string> = {
  voo: 'Acompanhando voo', pleno: 'Pleno', economico: 'Econômico', silencioso: 'Silencioso',
  pulsado: 'Pulsado escutando', cochilo: 'Pulsado cochilando', rajada: 'WiFi religado',
  envio: 'Enviando ao app', sono: 'Sono profundo', ligando: 'Ligando', sem_aviso: 'Sem aviso do receptor',
}

export interface Aviso { t: number; texto: string }
/** Um bloco com a hora real (ms) do primeiro registro dele. */
export interface BlocoDatado { t: number; bloco: Bloco; shunt: [number, number, number] }

export interface Minuto {
  t: number
  ms: number          // tempo com leitura dentro do minuto
  v: (number | null)[]   // V médio por canal; null = canal não medido
  ma: (number | null)[]  // mA médio por canal
  max: (number | null)[] // maior mA por canal
  fase: Fase          // a que mais durou
}
// ms é o tempo na fase; msc é o tempo em que cada canal foi medido nela.
export interface TotalFase { ms: number; msc: number[]; mah: number[]; max: number[] }
export interface Analise {
  minutos: Minuto[]
  fases: Partial<Record<Fase, TotalFase>>
  totalMs: number
  msc: number[]        // tempo medido de cada canal
  mah: number[]        // painel, bateria, receptor
  saturados: number    // registros em que algum canal passou do limite
}

interface Estado { nivel: number; periodo: number; wifi: boolean; http: boolean; dorme: '' | 'pulso' | 'fundo'; ultimo: number; ligando: boolean }
// Bit do registro que marca canal sem medição (CH1; os outros são os seguintes).
const FLAG_SEM_CH1 = 0x20
const AVISO_VALE_MS = 30_000 // o receptor repete o estado a cada 10 s

function aplicar(e: Estado, a: Aviso) {
  const s = a.texto
  e.ultimo = a.t
  if (s === 'B') Object.assign(e, { nivel: -1, http: false, dorme: '', ligando: true })
  else if (s === 'A') e.dorme = ''
  else if (s === 'Z pulso') e.dorme = 'pulso'
  else if (s === 'Z fundo') e.dorme = 'fundo'
  else if (s === 'H 1') e.http = true
  else if (s === 'H 0') e.http = false
  else {
    const m = /^S n=(\d) p=(\d) w=([01])/.exec(s)
    if (m) Object.assign(e, { nivel: Number(m[1]), periodo: Number(m[2]), wifi: m[3] === '1', dorme: '', ligando: false })
  }
}

function fase(e: Estado, t: number): Fase {
  if (e.dorme === 'fundo') return 'sono'
  const idade = t - e.ultimo
  if (e.dorme === 'pulso') return idade < 3_700_000 ? 'cochilo' : 'sem_aviso'
  if (idade > AVISO_VALE_MS) return 'sem_aviso'
  if (e.http) return 'envio'
  if (e.ligando) return 'ligando'
  if (e.periodo === 0 && e.nivel >= 0) return 'voo'
  if (e.nivel === 0) return 'pleno'
  if (e.nivel === 1) return 'economico'
  if (e.nivel === 2) return e.wifi ? 'rajada' : 'silencioso'
  if (e.nivel === 3) return e.wifi ? 'rajada' : 'pulsado'
  return 'sem_aviso'
}

/**
 * Analisa os registros entre `ini` e `fim`. `avisos` pode (e deve) incluir
 * avisos anteriores a `ini`, para saber o estado no começo.
 */
export function analisar(blocos: BlocoDatado[], avisos: Aviso[], ini: number, fim: number): Analise {
  avisos = [...avisos].sort((a, b) => a.t - b.t)
  blocos = [...blocos].sort((a, b) => a.t - b.t)
  const est: Estado = { nivel: -1, periodo: -1, wifi: true, http: false, dorme: '', ultimo: -Infinity, ligando: false }
  let proximoAviso = 0

  const fases: Analise['fases'] = {}
  const mah = [0, 0, 0]
  let totalMs = 0
  const msc = [0, 0, 0]
  let saturados = 0
  const minutos = new Map<number, { ms: number; msc: number[]; v: number[]; ma: number[]; max: number[]; porFase: Partial<Record<Fase, number>> }>()

  // A duração de um registro é a distância até o seguinte, então cada um só é
  // somado quando o próximo chega.
  const v = new Int32Array(9)
  let pend: { t: number; flags: number; shunt: number[] } | null = null
  const somar = (proximoT: number) => {
    if (!pend) return
    const { t, flags, shunt } = pend
    pend = null
    const passo = proximoT - t
    const dur = passo > 0 && passo < 300 ? passo : 105 // depois de uma lacuna
    while (proximoAviso < avisos.length && avisos[proximoAviso].t <= t) aplicar(est, avisos[proximoAviso++])
    if (t < ini || t >= fim) return
    const f = fase(est, t)
    const tf = fases[f] ??= { ms: 0, msc: [0, 0, 0], mah: [0, 0, 0], max: [0, 0, 0] }
    const chave = Math.floor(t / 60_000) * 60_000
    let m = minutos.get(chave)
    if (!m) minutos.set(chave, m = { ms: 0, msc: [0, 0, 0], v: [0, 0, 0], ma: [0, 0, 0], max: [-Infinity, -Infinity, -Infinity], porFase: {} })
    totalMs += dur
    tf.ms += dur
    m.ms += dur
    m.porFase[f] = (m.porFase[f] ?? 0) + dur
    if (flags & 7) saturados++
    for (let c = 0; c < 3; c++) {
      if (flags & (FLAG_SEM_CH1 << c)) continue
      msc[c] += dur
      tf.msc[c] += dur
      m.msc[c] += dur
      const ma = v[3 * c + 1] * 5000 / shunt[c]
      const pico = v[3 * c + 2] * 5000 / shunt[c]
      const q = ma * dur / 3_600_000
      mah[c] += q
      tf.mah[c] += q
      tf.max[c] = Math.max(tf.max[c], pico)
      m.ma[c] += ma * dur
      m.v[c] += v[3 * c] / 1000 * dur
      m.max[c] = Math.max(m.max[c], pico)
    }
  }

  for (const { t, bloco, shunt } of blocos) {
    cadaRegistro(bloco, r => {
      const tr = t + ((r.tMs - bloco.tMs) >>> 0)
      somar(tr)
      v.set(r.v)
      pend = { t: tr, flags: r.flags, shunt }
    })
  }
  somar(Infinity)

  return {
    minutos: [...minutos].sort((a, b) => a[0] - b[0]).map(([t, m]) => ({
      t,
      ms: m.ms,
      v: m.v.map((x, c) => m.msc[c] ? Math.round(x / m.msc[c] * 1000) / 1000 : null),
      ma: m.ma.map((x, c) => m.msc[c] ? Math.round(x / m.msc[c] * 10) / 10 : null),
      max: m.max.map((x, c) => m.msc[c] ? Math.round(x * 10) / 10 : null),
      fase: (Object.entries(m.porFase) as [Fase, number][]).sort((a, b) => b[1] - a[1])[0][0],
    })),
    fases, totalMs, msc, mah, saturados,
  }
}

/** Valores da "Calibrar consumo" tirados da medição do canal do receptor. */
export interface Medido { fullMa?: number; ecoMa?: number; silentMa?: number; lightSleepMa?: number; deepMa?: number }
export const MINIMO_CALIBRAR_MS = 5 * 60_000
const ORIGEM: Record<keyof Medido, Fase[]> = {
  fullMa: ['pleno', 'voo'], ecoMa: ['economico'], silentMa: ['silencioso', 'pulsado'], lightSleepMa: ['cochilo'], deepMa: ['sono'],
}

export function calibrar(dias: Pick<Analise, 'fases'>[]): Medido {
  const out: Medido = {}
  for (const [campo, fs] of Object.entries(ORIGEM) as [keyof Medido, Fase[]][]) {
    let ms = 0, q = 0
    for (const d of dias) for (const f of fs) {
      const t = d.fases[f]
      if (t) { ms += t.msc?.[2] ?? t.ms; q += t.mah[2] } // resumo antigo não tem msc
    }
    if (ms >= MINIMO_CALIBRAR_MS) out[campo] = Math.max(0, Math.round(q * 3_600_000 / ms * 10) / 10)
  }
  return out
}
