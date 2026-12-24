/**
 * Armazenamento das leituras do medidor de energia, em disco (DATA_DIR/energia;
 * em desenvolvimento, .data/energia).
 *
 *   config.json          liga/desliga, receptor acompanhado, usar na calibração
 *   estado.json          último envio e o que já foi recebido de cada boot
 *   AAAA-MM-DD.blocos    [f64 hora do 1º registro][3×u32 resistores][bloco]…
 *   AAAA-MM-DD.avisos    uma linha JSON por aviso do receptor
 *   AAAA-MM-DD.resumo    análise por minuto, gravada quando o detalhe é apagado
 *
 * O envio não tem senha (decisão do usuário), então há limites de tamanho, de
 * frequência e de espaço em disco.
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { lerCorpo, BLOCO_CAB_B } from './protocolo'
import { analisar, calibrar, type Analise, type Aviso, type BlocoDatado, type Medido } from './analise'

const DIR = path.join(process.env.DATA_DIR || path.join(process.cwd(), '.data'), 'energia')
const DIA_MS = 86_400_000
const FUSO_MS = 3 * 3_600_000 // dia local de Brasília (UTC-3)
const DIAS_DETALHE = 7
const DIAS_RESUMO = 400
const MAX_TOTAL_B = 300e6
const REGISTRO_DISCO_B = 8 + 12 // hora e resistores antes de cada bloco

export interface Config { enabled: boolean; receiver: string; useMeasured: boolean }
export interface Estado {
  em: number // última vez que o medidor falou
  semHora: boolean
  ciclosPerdidos: number
  registrosDescartados: number
  eventosDescartados: number
  errosI2c: number
  /** Próximo registro e aviso esperados de cada boot, para ignorar repetições. */
  boots: { id: number; bloco: number; aviso: number }[]
}

const CONFIG_PADRAO: Config = { enabled: true, receiver: '', useMeasured: false }

export const diaDe = (t: number) => new Date(t - FUSO_MS).toISOString().slice(0, 10)
export const inicioDoDia = (dia: string) => Date.parse(`${dia}T00:00:00Z`) + FUSO_MS
export const DIA_VALIDO = /^\d{4}-\d{2}-\d{2}$/
const arq = (nome: string) => path.join(DIR, nome)

async function lerJson<T>(nome: string): Promise<T | null> {
  try { return JSON.parse(await fs.readFile(arq(nome), 'utf8')) as T } catch { return null }
}
async function gravarJson(nome: string, dados: unknown) {
  await fs.mkdir(DIR, { recursive: true })
  await fs.writeFile(arq(nome + '.tmp'), JSON.stringify(dados))
  await fs.rename(arq(nome + '.tmp'), arq(nome))
}

// Uma fila para as gravações: o Next pode ter uma cópia do módulo por rota.
const g = globalThis as unknown as { __energiaFila?: Promise<unknown> }
function emFila<T>(fn: () => Promise<T>): Promise<T> {
  const r = (g.__energiaFila ?? Promise.resolve()).then(fn, fn)
  g.__energiaFila = r.catch(() => undefined)
  return r
}

export async function lerConfig(): Promise<Config> {
  return { ...CONFIG_PADRAO, ...await lerJson<Partial<Config>>('config.json') }
}
export function gravarConfig(mudanca: Partial<Config>) {
  return emFila(async () => {
    const c = { ...await lerConfig(), ...mudanca }
    await gravarJson('config.json', c)
    return c
  })
}
export const lerEstado = () => lerJson<Estado>('estado.json')

/** Guarda um envio do medidor. Lança erro se o corpo for inválido. */
export function receber(corpo: Uint8Array, agora = Date.now()) {
  const { cab, eventos, blocos } = lerCorpo(corpo)
  if (cab.shuntUohm.some(s => s < 1000 || s > 10_000_000)) throw new Error('resistor fora da faixa')
  return emFila(async () => {
    const estado = await lerEstado()
    const boots = estado?.boots ?? []
    const boot = boots.find(b => b.id === cab.bootId) ?? { id: cab.bootId, bloco: 0, aviso: 0 }
    // Hora real de um item; sem NTP no medidor, vale a hora do servidor.
    const base = cab.epochMs || agora
    const hora = (tMs: number) => base - ((cab.agoraMs - tMs) >>> 0)
    const aceita = (t: number) => t > agora - (DIAS_DETALHE + 1) * DIA_MS && t < agora + 300_000

    const porArquivo = new Map<string, Buffer[]>()
    const anexar = (nome: string, b: Buffer) => {
      const l = porArquivo.get(nome)
      if (l) l.push(b); else porArquivo.set(nome, [b])
    }
    for (const b of blocos) {
      if (b.seq < boot.bloco) continue
      boot.bloco = b.seq + b.n
      const t = hora(b.tMs)
      if (!aceita(t)) continue
      const h = Buffer.alloc(REGISTRO_DISCO_B)
      h.writeDoubleLE(t, 0)
      cab.shuntUohm.forEach((s, i) => h.writeUInt32LE(s, 8 + 4 * i))
      const bl = Buffer.alloc(BLOCO_CAB_B)
      bl.writeUInt32LE(b.seq, 0)
      bl.writeUInt32LE(b.tMs, 4)
      bl.writeUInt16LE(b.n, 8)
      bl.writeUInt16LE(b.dados.length, 10)
      anexar(`${diaDe(t)}.blocos`, Buffer.concat([h, bl, b.dados]))
    }
    for (const e of eventos) {
      if (e.seq < boot.aviso) continue
      boot.aviso = e.seq + 1
      const t = hora(e.tMs)
      if (aceita(t)) anexar(`${diaDe(t)}.avisos`, Buffer.from(JSON.stringify({ t, texto: e.texto }) + '\n'))
    }

    await fs.mkdir(DIR, { recursive: true })
    for (const [nome, partes] of porArquivo) await fs.appendFile(arq(nome), Buffer.concat(partes))
    await gravarJson('estado.json', {
      em: agora,
      semHora: !cab.epochMs,
      ciclosPerdidos: cab.ciclosPerdidos,
      registrosDescartados: cab.registrosDescartados,
      eventosDescartados: cab.eventosDescartados,
      errosI2c: cab.errosI2c,
      boots: [boot, ...boots.filter(b => b.id !== boot.id)].slice(0, 8),
    } satisfies Estado)
    await limpar(agora)
    return (await lerConfig()).enabled
  })
}

async function lerBlocos(dia: string): Promise<BlocoDatado[]> {
  let buf: Buffer
  try { buf = await fs.readFile(arq(`${dia}.blocos`)) } catch { return [] }
  const out: BlocoDatado[] = []
  let o = 0
  while (o + REGISTRO_DISCO_B + BLOCO_CAB_B <= buf.length) {
    const t = buf.readDoubleLE(o)
    const shunt: [number, number, number] = [buf.readUInt32LE(o + 8), buf.readUInt32LE(o + 12), buf.readUInt32LE(o + 16)]
    o += REGISTRO_DISCO_B
    const len = buf.readUInt16LE(o + 10)
    if (o + BLOCO_CAB_B + len > buf.length) break // gravação interrompida
    out.push({ t, shunt, bloco: { seq: buf.readUInt32LE(o), tMs: buf.readUInt32LE(o + 4), n: buf.readUInt16LE(o + 8), dados: buf.subarray(o + BLOCO_CAB_B, o + BLOCO_CAB_B + len) } })
    o += BLOCO_CAB_B + len
  }
  return out
}

async function lerAvisos(dia: string): Promise<Aviso[]> {
  try {
    return (await fs.readFile(arq(`${dia}.avisos`), 'utf8')).split('\n').flatMap(l => {
      try { return l ? [JSON.parse(l) as Aviso] : [] } catch { return [] }
    })
  } catch { return [] }
}

const diaAnterior = (dia: string) => diaDe(inicioDoDia(dia) - 1)
// A VM é pequena: um dia cheio leva segundos para analisar, então o resultado
// vale por alguns minutos mesmo que já tenham chegado leituras novas.
const VALE_MS = 5 * 60_000
const cache = new Map<string, { chave: string; em: number; analise: Analise }>()

export async function analisarDia(dia: string): Promise<Analise | null> {
  const tamanho = async (nome: string) => { try { return (await fs.stat(arq(nome))).size } catch { return -1 } }
  const antes = diaAnterior(dia)
  const chave = [await tamanho(`${dia}.blocos`), await tamanho(`${dia}.avisos`), await tamanho(`${antes}.avisos`)].join()
  if (chave.startsWith('-1,')) return lerJson<Analise>(`${dia}.resumo`)
  const c = cache.get(dia)
  if (c && (c.chave === chave || Date.now() - c.em < VALE_MS)) return c.analise
  const ini = inicioDoDia(dia)
  // Um dia inteiro de sono profundo pode vir de um aviso da véspera.
  const avisos = [...(await lerAvisos(antes)).slice(-200), ...await lerAvisos(dia)]
  const analise = analisar(await lerBlocos(dia), avisos, ini, ini + DIA_MS)
  cache.set(dia, { chave, em: Date.now(), analise })
  return analise
}

async function arquivos(): Promise<string[]> {
  try { return await fs.readdir(DIR) } catch { return [] }
}

export async function listarDias(): Promise<string[]> {
  const dias = (await arquivos()).filter(n => /\.(blocos|resumo)$/.test(n)).map(n => n.slice(0, 10))
  return [...new Set(dias)].sort()
}

/** Consumo medido por nível nos últimos dias com detalhe. */
export async function medido(): Promise<Medido> {
  const dias = (await listarDias()).slice(-DIAS_DETALHE)
  const analises: Analise[] = []
  for (const dia of dias) { // um de cada vez, para não juntar tudo na memória
    const a = await analisarDia(dia)
    if (a) analises.push(a)
  }
  return calibrar(analises)
}

let limpoEm = 0
/** De hora em hora: resume os dias antigos e apaga o que passar do limite. */
async function limpar(agora: number) {
  if (agora - limpoEm < 3_600_000) return
  limpoEm = agora
  const corte = diaDe(agora - DIAS_DETALHE * DIA_MS)
  const corteResumo = diaDe(agora - DIAS_RESUMO * DIA_MS)
  for (const nome of await arquivos()) {
    const dia = nome.slice(0, 10)
    if (!DIA_VALIDO.test(dia)) continue
    if (nome.endsWith('.blocos') && dia < corte) {
      const a = await analisarDia(dia)
      if (a) await gravarJson(`${dia}.resumo`, a)
      await fs.rm(arq(nome), { force: true })
    } else if (nome.endsWith('.avisos') && dia < diaAnterior(corte)) {
      await fs.rm(arq(nome), { force: true })
    } else if (nome.endsWith('.resumo') && dia < corteResumo) {
      await fs.rm(arq(nome), { force: true })
    }
  }
  // Teto de disco: apaga o mais antigo.
  const itens = await Promise.all((await arquivos()).filter(n => DIA_VALIDO.test(n.slice(0, 10))).sort()
    .map(async n => ({ n, b: (await fs.stat(arq(n))).size })))
  let total = itens.reduce((s, i) => s + i.b, 0)
  for (const i of itens) {
    if (total <= MAX_TOTAL_B) break
    await fs.rm(arq(i.n), { force: true })
    total -= i.b
  }
}
