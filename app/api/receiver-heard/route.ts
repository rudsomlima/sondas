import { NextRequest, NextResponse } from 'next/server'
import { readHeardFrames } from '@/app/lib/heardFrames'
import { receiverKey } from '@/app/lib/receiverKey'

// GET ?receiver=key — último quadro de cada sonda que este receptor ouviu nas
// últimas 24 h (mais recente primeiro), com a taxa de recepção. Ver heardFrames.ts.
export async function GET(req: NextRequest) {
  const key = req.nextUrl.searchParams.get('receiver')
  if (!key) return NextResponse.json({ ok: false, error: 'receiver obrigatório' }, { status: 400 })
  const since = Date.now() - 24 * 60 * 60_000
  const frames = Object.values(await readHeardFrames())
    .filter(f => f.atMs > since && receiverKey(f.prefix) === key)
    .sort((a, b) => b.atMs - a.atMs)
  return NextResponse.json({ ok: true, frames })
}
