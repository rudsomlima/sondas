'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Download, Gauge } from 'lucide-react'
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceArea, ReferenceLine } from 'recharts'
import { CHART } from '@/app/lib/tokens'
import { GMT3 } from '@/app/lib/types'
import { receiverKey } from '@/app/lib/receiverKey'
import type { KnownReceiver } from '@/app/lib/settings'
import { FASES, FASE_LABEL, type Analise, type Fase, type Medido, type Minuto } from '@/app/lib/energia/analise'
import type { Config, Estado } from '@/app/lib/energia/store'
import { PanelTitle } from './Collapsible'

interface Dados {
  config: Config
  estado: Estado | null
  dias: string[]
  dia: string | null
  analise: Analise | null
  calibracao: Medido
}

// Cor acompanha o canal (validadas para o fundo escuro do app).
const CANAIS = [
  { nome: 'Painel', cor: '#3987e5' },
  { nome: 'Bateria', cor: '#d95926' },
  { nome: 'Receptor', cor: '#199e70' },
]
const CAMPOS: [keyof Medido, string][] = [
  ['fullMa', 'Pleno'], ['ecoMa', 'Econômico'], ['silentMa', 'Silencioso'], ['lightSleepMa', 'Pulsado cochilando'], ['deepMa', 'Sono profundo'],
]

const num = (n: number, casas = 1) => n.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas })
const hora = (t: number) => new Date(t + GMT3).toISOString().slice(11, 16)
const dataCurta = (dia: string) => dia.split('-').reverse().join('/')
function duracao(ms: number) {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.round(s / 60)} min`
  return `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min`
}

interface Ponto { t: number; fase?: Fase; i0?: number; i1?: number; i2?: number; v0?: number; v1?: number; v2?: number }

/** Um ponto por minuto; minuto sem leitura vira buraco na linha, não reta. */
function pontos(minutos: Minuto[]): Ponto[] {
  const out: Ponto[] = []
  for (const [i, m] of minutos.entries()) {
    if (i && m.t - minutos[i - 1].t > 90_000) out.push({ t: minutos[i - 1].t + 60_000 })
    const x = (n: number | null) => n ?? undefined // canal não medido vira buraco na linha
    out.push({ t: m.t, fase: m.fase, i0: x(m.ma[0]), i1: x(m.ma[1]), i2: x(m.ma[2]), v0: x(m.v[0]), v1: x(m.v[1]), v2: x(m.v[2]) })
  }
  return out
}

/** Trechos contínuos em que a fase foi a escolhida, para destacar no gráfico. */
function trechos(minutos: Minuto[], fase: Fase) {
  const out: [number, number][] = []
  for (const m of minutos) {
    if (m.fase !== fase) continue
    const ultimo = out.at(-1)
    if (ultimo && m.t - ultimo[1] <= 60_000) ultimo[1] = m.t + 60_000
    else out.push([m.t, m.t + 60_000])
  }
  return out
}

function Grafico({ titulo, dados, campo, unidade, casas, destaque }: {
  titulo: string; dados: Ponto[]; campo: 'i' | 'v'; unidade: string; casas: number; destaque: [number, number][]
}) {
  return (
    <div>
      <p className="text-[10px] text-faint uppercase tracking-wide mb-1">{titulo}</p>
      <ResponsiveContainer width="100%" height={180}>
        <LineChart data={dados} margin={{ top: 4, right: 8, bottom: 0, left: 0 }} syncId="energia">
          <CartesianGrid stroke={CHART.grid} vertical={false} />
          <XAxis dataKey="t" type="number" domain={['dataMin', 'dataMax']} tickFormatter={hora} tick={{ fill: CHART.tick, fontSize: 10 }} stroke={CHART.grid} />
          <YAxis width={44} tick={{ fill: CHART.tick, fontSize: 10 }} stroke={CHART.grid} domain={campo === 'v' ? ['auto', 'auto'] : [(min: number) => Math.min(0, Math.floor(min)), 'auto']} />
          {destaque.map(([a, b]) => <ReferenceArea key={a} x1={a} x2={b} fill="#ffffff" fillOpacity={0.09} ifOverflow="hidden" />)}
          {campo === 'i' && <ReferenceLine y={0} stroke={CHART.tick} strokeOpacity={0.5} />}
          <Tooltip
            contentStyle={{ background: '#11151c', border: `1px solid ${CHART.grid}`, borderRadius: 6, fontSize: 11 }}
            itemStyle={{ color: '#e5e7eb' }}
            labelFormatter={(t, p) => {
              const fase = (p?.[0]?.payload as Ponto | undefined)?.fase
              return `${hora(Number(t))}${fase ? ` · ${FASE_LABEL[fase]}` : ''}`
            }}
            formatter={(v, nome) => [`${num(Number(v), casas)} ${unidade}`, nome]}
          />
          {CANAIS.map((c, i) => (
            <Line key={c.nome} dataKey={`${campo}${i}`} name={c.nome} stroke={c.cor} strokeWidth={2} dot={false} isAnimationActive={false} />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

function baixarCsv(dia: string, minutos: Minuto[]) {
  const n = (x: number | null) => x == null ? '' : String(x).replace('.', ',')
  const linhas = ['hora;fase;painel_V;painel_mA;bateria_V;bateria_mA;receptor_V;receptor_mA;receptor_max_mA']
  for (const m of minutos) {
    linhas.push([hora(m.t), FASE_LABEL[m.fase], n(m.v[0]), n(m.ma[0]), n(m.v[1]), n(m.ma[1]), n(m.v[2]), n(m.ma[2]), n(m.max[2])].join(';'))
  }
  const url = URL.createObjectURL(new Blob(['\ufeff' + linhas.join('\n')], { type: 'text/csv' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `energia-${dia}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

export default function EnergyMeterPanel({ activePrefix, receivers }: { activePrefix: string; receivers: KnownReceiver[] }) {
  const [dados, setDados] = useState<Dados | null>(null)
  const [dia, setDia] = useState('') // vazio = o mais recente
  const [falha, setFalha] = useState('')
  const [fase, setFase] = useState<Fase | null>(null)

  const carregar = useCallback(async () => {
    try {
      const r = await fetch(`/api/energy-meter?dia=${dia}`, { cache: 'no-store' })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      setDados(await r.json())
      setFalha('')
    } catch (e) {
      setFalha(`Não consegui ler o medidor (${(e as Error).message})`)
    }
  }, [dia])
  useEffect(() => {
    carregar()
    const id = setInterval(carregar, 60_000)
    return () => clearInterval(id)
  }, [carregar])

  const mudar = async (mudanca: Partial<Config>) => {
    const r = await fetch('/api/energy-meter/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(mudanca) }).catch(() => null)
    if (!r?.ok) { setFalha('Não consegui salvar o ajuste'); return }
    await carregar()
  }

  const analise = dados?.analise ?? null
  // Resumo gravado antes de existir msc: tudo medido o tempo todo.
  const msc = analise?.msc ?? [analise?.totalMs ?? 0, analise?.totalMs ?? 0, analise?.totalMs ?? 0]
  const serie = useMemo(() => pontos(analise?.minutos ?? []), [analise])
  const destaque = useMemo(() => fase && analise ? trechos(analise.minutos, fase) : [], [analise, fase])

  if (!dados) return <div className="panel p-5 mb-6 text-sm text-gray-400">{falha || 'Carregando…'}</div>

  const { config, estado, calibracao } = dados
  const atraso = estado ? Date.now() - estado.em : Infinity
  const chaves = [...new Set([...receivers.map(r => receiverKey(r.prefix)), ...(activePrefix ? [receiverKey(activePrefix)] : []), ...(config.receiver ? [config.receiver] : [])])]
  const nomeDe = (k: string) => receivers.find(r => receiverKey(r.prefix) === k)?.displayName ?? k

  return (
    <div className="panel p-5 mb-6 space-y-4">
      <PanelTitle icon={<Gauge size={14} className="text-blue-400" />}>Medidor de energia</PanelTitle>
      {falha && <p className="text-xs text-red-400">{falha}</p>}

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={config.enabled} onChange={e => mudar({ enabled: e.target.checked })} />
          <span className="text-gray-200">Medir</span>
        </label>
        <label className="flex items-center gap-2">
          <span className="text-gray-400">Receptor acompanhado</span>
          <select value={config.receiver} onChange={e => mudar({ receiver: e.target.value })} className="bg-bg border border-border rounded-md text-white px-2 py-1">
            <option value="">nenhum</option>
            {chaves.map(k => <option key={k} value={k}>{nomeDe(k)}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={config.useMeasured} disabled={!config.receiver} onChange={e => mudar({ useMeasured: e.target.checked })} />
          <span className="text-gray-200">Usar o consumo medido na &quot;Calibrar consumo&quot;</span>
        </label>
      </div>

      <p className={`text-[11px] ${atraso > 5 * 60_000 ? 'text-amber-400' : 'text-faint'}`}>
        {estado
          ? `Último envio há ${duracao(atraso)} · leituras perdidas: ${estado.ciclosPerdidos} · registros descartados: ${estado.registrosDescartados} · erros do sensor: ${estado.errosI2c}${estado.semHora ? ' · medidor sem hora certa (usando a do servidor)' : ''}`
          : 'O medidor ainda não enviou nada.'}
        {!config.enabled && ' A medição está desligada; o medidor obedece no próximo envio.'}
      </p>

      {dados.dias.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-gray-400">Dia</span>
          <select value={dados.dia ?? ''} onChange={e => setDia(e.target.value)} className="bg-bg border border-border rounded-md text-white px-2 py-1">
            {[...dados.dias].reverse().map(d => <option key={d} value={d}>{dataCurta(d)}</option>)}
          </select>
          {analise && dados.dia && (
            <button type="button" onClick={() => baixarCsv(dados.dia!, analise.minutos)} className="ml-auto flex items-center gap-1.5 text-[11px] text-blue-400 hover:underline">
              <Download size={12} /> Baixar planilha
            </button>
          )}
        </div>
      )}

      {analise && analise.totalMs > 0 && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {[
              ['Gerado pelo painel', analise.mah[0], msc[0]],
              ['Saldo da bateria', analise.mah[1], msc[1]],
              ['Consumido pelo receptor', analise.mah[2], msc[2]],
            ].map(([rotulo, v, medidoMs]) => (
              <div key={rotulo} className="bg-bg border border-border rounded-md p-3">
                <p className="text-[10px] text-faint uppercase tracking-wide">{rotulo}</p>
                <p className="text-lg text-white mono">{medidoMs ? num(v as number) : '—'} <span className="text-xs text-faint">mAh</span></p>
                <p className="text-[10px] text-faint">{medidoMs ? `medido por ${duracao(medidoMs as number)}` : 'não medido neste dia'}</p>
              </div>
            ))}
          </div>
          <p className="text-[11px] text-faint">
            Sobre {duracao(analise.totalMs)} de leitura neste dia.
            {analise.saturados > 0 && ` Um canal passou do limite do sensor em ${analise.saturados} registros: nesses trechos o valor real é maior.`}
          </p>

          <div className="flex flex-wrap gap-x-4 text-[11px] text-gray-300">
            {CANAIS.map(c => <span key={c.nome} className="flex items-center gap-1.5"><span className="w-3 h-0.5 inline-block" style={{ background: c.cor }} />{c.nome}</span>)}
          </div>
          <Grafico titulo="Corrente (média por minuto, mA) — na bateria, positivo é carregando" dados={serie} campo="i" unidade="mA" casas={1} destaque={destaque} />
          <Grafico titulo="Tensão (média por minuto, V)" dados={serie} campo="v" unidade="V" casas={2} destaque={destaque} />

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-faint text-left">
                <tr>
                  <th className="font-normal py-1">Fase do receptor</th>
                  <th className="font-normal text-right">Tempo</th>
                  <th className="font-normal text-right">Média</th>
                  <th className="font-normal text-right">Máxima</th>
                  <th className="font-normal text-right">Consumo</th>
                  <th className="font-normal text-right">Parte</th>
                </tr>
              </thead>
              <tbody className="mono">
                {FASES.map(f => {
                  const t = analise.fases[f]
                  if (!t) return null
                  const medidoMs = t.msc?.[2] ?? t.ms // consumo: só o tempo com o receptor medido
                  return (
                    <tr key={f} className={`border-t border-border cursor-pointer ${fase === f ? 'bg-white/10' : 'hover:bg-white/5'}`} onClick={() => setFase(x => x === f ? null : f)}>
                      <td className="py-1 font-sans text-gray-200">
                        <button type="button" aria-pressed={fase === f} className="text-left">{FASE_LABEL[f]}</button>
                      </td>
                      <td className="text-right text-gray-300">{duracao(t.ms)}</td>
                      <td className="text-right text-gray-300">{medidoMs ? `${num(t.mah[2] * 3_600_000 / medidoMs)} mA` : '—'}</td>
                      <td className="text-right text-gray-300">{medidoMs ? `${num(t.max[2], 0)} mA` : '—'}</td>
                      <td className="text-right text-white">{medidoMs ? `${num(t.mah[2], 2)} mAh` : '—'}</td>
                      <td className="text-right text-faint">{analise.mah[2] > 0 ? num(t.mah[2] / analise.mah[2] * 100, 0) : '0'}%</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <p className="text-[11px] text-faint mt-1">Toque numa fase para destacar no gráfico os minutos em que ela predominou.</p>
          </div>
        </>
      )}

      <div>
        <p className="text-[10px] text-faint uppercase tracking-wide mb-1">Consumo medido por nível (últimos 7 dias)</p>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {CAMPOS.map(([k, rotulo]) => (
            <span key={k} className="text-gray-400">{rotulo}: <span className="mono text-white">{calibracao[k] != null ? `${num(calibracao[k]!)} mA` : '—'}</span></span>
          ))}
        </div>
        <p className="text-[11px] text-faint mt-1">Um nível só aparece depois de 5 minutos medidos nele.</p>
      </div>
    </div>
  )
}
