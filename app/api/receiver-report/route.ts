import { NextRequest, NextResponse } from 'next/server'
import { recordCollected } from '@/app/lib/receiverCollect'
import { parseRdzPmu, parseRdzSleep, parseRdzPower, parseRdzNet, parseRdzBoot, parseRdzOtaFail } from '@/app/lib/mqtt'
import { writeInstalledFirmware, upsertKnownReceiver, writeReceiverLiveStatus, writeOtaFail } from '@/app/lib/blobStore'
import { receiverKey } from '@/app/lib/receiverKey'
import { parseHeard, handleHeardSonde } from '@/app/lib/receiverHeard'

// POST { prefix, pmu?, sleep?, power?, fw? } — reporte direto do firmware ao
// acordar, sem passar por MQTT/cron. Substitui, pra persistência no R2, a
// dependência de um broker público retendo mensagem + o cron do servidor
// pegando a janela certa (ver mqttServerPoll.ts) — o TTGO chama isso uma vez
// por ciclo de wake, com os MESMOS JSONs que já publicava nos tópicos
// {prefix}pmu/sleep/power, só que via HTTPS direto pra cá. `fw: {version}` é
// a versão instalada (reportVersion em conn-report.cpp), pro painel "Meu
// Receptor" comparar com o que está publicado em /api/firmware/[receiver].
// Mesmo modelo de confiança de /api/register-receiver: sem chave, o prefix
// é a identidade (só afeta o próprio histórico de quem o usa).
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const prefix = typeof body?.prefix === 'string' ? body.prefix.trim() : ''
    if (!prefix) {
      return NextResponse.json({ ok: false, error: 'prefix obrigatório' }, { status: 400 })
    }

    const pmu   = body?.pmu   ? parseRdzPmu(JSON.stringify(body.pmu))     : null
    const sleep = body?.sleep ? parseRdzSleep(JSON.stringify(body.sleep)) : null
    const power = body?.power ? parseRdzPower(JSON.stringify(body.power)) : null
    // O firmware (reportPmu, conn-report.cpp) manda "sh" — envio ao SondeHub —
    // no NÍVEL DE CIMA do corpo, ao lado de "net", não dentro dele. Junta aqui
    // pro parseRdzNet achar; sem isso os contadores nunca eram gravados.
    const netRaw = body?.net && typeof body.net === 'object'
      ? (body.sh && !body.net.sh ? { ...body.net, sh: body.sh } : body.net)
      : null
    const net   = netRaw ? parseRdzNet(JSON.stringify(netRaw)) : null
    const boot  = body?.boot  ? parseRdzBoot(JSON.stringify(body.boot))   : null
    const now = Date.now()
    const otaFail = body?.ota_fail ? parseRdzOtaFail(JSON.stringify(body.ota_fail), now) : null
    const fwVersion = typeof body?.fw?.version === 'string' ? body.fw.version.trim() : ''

    // `heard`: quadro mais recente que o receptor decodificou → aviso de
    // lançamento na hora e último quadro pro aviso de pouso (ver
    // app/lib/receiverHeard.ts). Não espera o envio ao Telegram: o firmware tem
    // timeout curto e não pode ficar pendurado aqui.
    const heard = body?.heard ? parseHeard(body.heard, prefix) : null
    if (heard) void handleHeardSonde(heard)

    if (!pmu && !sleep && !power && !net && !boot && !otaFail && !fwVersion) {
      if (heard) return NextResponse.json({ ok: true, heard: true })
      return NextResponse.json({ ok: false, error: 'nenhum dado reconhecido em pmu/sleep/power/net/boot/ota_fail/fw/heard' }, { status: 400 })
    }

    // Um só instante pros dois escritos abaixo — ver comentário em
    // writeReceiverLiveStatus (blobStore.ts).
    const key = receiverKey(prefix)
    if (fwVersion) await writeInstalledFirmware(key, fwVersion)
    if (otaFail) await writeOtaFail(key, otaFail)
    await upsertKnownReceiver(prefix)
    if (pmu || sleep || power || net || boot) {
      await writeReceiverLiveStatus(key, { pmu: pmu ?? undefined, sleep: sleep ?? undefined, power: power ?? undefined, net: net ?? undefined, boot: boot ?? undefined }, now)
    }

    const updated = await recordCollected(prefix, { pmu: pmu ?? undefined, sleep: sleep ?? undefined, power: power ?? undefined, boot: boot ?? undefined }, now)
    return NextResponse.json({ ok: true, updated })
  } catch {
    return NextResponse.json({ ok: false, error: 'Erro ao processar reporte' }, { status: 500 })
  }
}
