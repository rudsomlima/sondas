import { NextRequest, NextResponse } from 'next/server'
import { CORPO_MAX } from '@/app/lib/energia/protocolo'
import { DIA_VALIDO, analisarDia, lerConfig, lerEstado, listarDias, medido, receber } from '@/app/lib/energia/store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_POR_MINUTO = 240 // atrasado, o medidor manda um lote a cada 0,5 s
let janela = 0
let pedidos = 0

const erro = (status: number, error: string) => NextResponse.json({ ok: false, error }, { status })

// POST: envio binário do medidor (medidor-energia/docs/PROTOCOLO.md).
export async function POST(req: NextRequest) {
  const agora = Math.floor(Date.now() / 60_000)
  if (agora !== janela) { janela = agora; pedidos = 0 }
  if (++pedidos > MAX_POR_MINUTO) return erro(429, 'muitos envios')
  if (Number(req.headers.get('content-length') ?? 0) > CORPO_MAX) return erro(413, 'corpo grande demais')

  const corpo = new Uint8Array(await req.arrayBuffer())
  if (corpo.length > CORPO_MAX) return erro(413, 'corpo grande demais')
  let gravacao: ReturnType<typeof receber>
  try { gravacao = receber(corpo) } catch (e) { return erro(400, (e as Error).message) }
  // Erro de disco vira 500, e o medidor tenta de novo.
  return NextResponse.json({ ok: true, enabled: await gravacao })
}

// GET ?dia=AAAA-MM-DD: análise do dia (padrão: o último), ajustes e calibração.
export async function GET(req: NextRequest) {
  const dias = await listarDias()
  const pedido = req.nextUrl.searchParams.get('dia') ?? ''
  const dia = DIA_VALIDO.test(pedido) ? pedido : dias.at(-1) ?? null
  const [config, estado, analise, calibracao] = await Promise.all([
    lerConfig(), lerEstado(), dia ? analisarDia(dia) : null, medido(),
  ])
  return NextResponse.json({ ok: true, config, estado, dias, dia, analise, calibracao })
}
