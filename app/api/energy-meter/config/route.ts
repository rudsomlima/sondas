import { NextRequest, NextResponse } from 'next/server'
import { gravarConfig, lerConfig, medido, type Config } from '@/app/lib/energia/store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// GET: ajustes e consumo medido (usado pela "Calibrar consumo").
export async function GET() {
  const [config, calibracao] = await Promise.all([lerConfig(), medido()])
  return NextResponse.json({ ok: true, config, calibracao })
}

// POST {enabled?, receiver?, useMeasured?}
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null) as Record<string, unknown> | null
  const mudanca: Partial<Config> = {}
  if (typeof body?.enabled === 'boolean') mudanca.enabled = body.enabled
  if (typeof body?.useMeasured === 'boolean') mudanca.useMeasured = body.useMeasured
  if (typeof body?.receiver === 'string') mudanca.receiver = body.receiver.slice(0, 64)
  if (!Object.keys(mudanca).length) return NextResponse.json({ ok: false, error: 'nada a mudar' }, { status: 400 })
  return NextResponse.json({ ok: true, config: await gravarConfig(mudanca) })
}
