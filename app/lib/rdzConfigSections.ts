/**
 * Metadados de exibição da config completa do rdzTTGOsonde — seções, rótulos
 * e tipo de input, espelhando RX_FSK/data/cfg.js (a própria UI web do
 * firmware) e os tipos de RX_FSK/RX_FSK.ino:config_list[]. Fonte da verdade
 * pro VALOR é sempre o firmware (via RdzConfig); isto aqui é só apresentação
 * — não precisa vir do wire.
 *
 * `needsReboot` é uma heurística nossa (o firmware não expõe isso por campo
 * hoje — só o texto genérico "itens marcados needs reboot" na própria página
 * de config dele, sem lista formal): tudo em hardware/pinos, mais os poucos
 * campos que o cfg.js já anota manualmente (kisstnc.active, mqtt.active,
 * oled_rst). Não é autoritativo — é só um alerta na UI pra guiar "aplicar +
 * reiniciar" vs "aplicar agora".
 */

export type RdzFieldKind = 'int' | 'double' | 'string' | 'intlist'

export interface RdzConfigFieldMeta {
  key: string
  label: string
  kind: RdzFieldKind
  needsReboot?: boolean
}

export interface RdzConfigSectionMeta {
  label: string
  fields: RdzConfigFieldMeta[]
}

const f = (key: string, label: string, kind: RdzFieldKind, needsReboot?: boolean): RdzConfigFieldMeta =>
  ({ key, label, kind, needsReboot })

/**
 * mqtt.report_interval é em SEGUNDOS desde o firmware dev20261203.1; até
 * dev20261110.x era em ms. O firmware novo converte sozinho valor >= 1000
 * (formato antigo), mas o ANTIGO leria "60" como 60 ms e reportaria sem
 * pausa. Por isso o app descobre a unidade pelo próprio valor guardado no
 * receptor (>= 1000 = firmware antigo, em ms) e converte na ida e na volta.
 */
export const REPORT_INTERVAL_KEY = 'mqtt.report_interval'

/** O receptor ainda guarda o intervalo em ms (firmware antigo). */
export function reportIntervalIsLegacyMs(raw: string | undefined): boolean {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 1000
}

/** Intervalo em segundos, qualquer que seja a unidade do firmware. */
export function reportIntervalSeconds(raw: string | undefined): number | undefined {
  const n = Number(raw)
  if (!raw || !Number.isFinite(n) || n <= 0) return undefined
  return n >= 1000 ? Math.round(n / 1000) : n
}

/** Valor digitado em segundos → o que o firmware instalado entende. */
export function reportIntervalToDevice(seconds: string, currentRaw: string | undefined): string {
  const n = Number(seconds)
  if (!Number.isFinite(n) || n <= 0 || n >= 1000) return seconds
  return reportIntervalIsLegacyMs(currentRaw) ? String(Math.round(n * 1000)) : String(Math.round(n))
}

export const RDZ_CONFIG_SECTIONS: RdzConfigSectionMeta[] = [
  {
    label: 'Geral',
    fields: [
      f('wifi', 'Modo WiFi (0=off, 1=cliente, 2=AP, 3=cliente ou AP, 4=cliente sem scan)', 'int'),
      f('mdnsname', 'Nome mDNS na rede', 'string', true),
      f('ephftp', 'Servidor FTP de efemérides (decoder RS92)', 'string'),
      f('debug', 'Nível de debug (0=err/1=warn/2=info/3=all; +10=cor)', 'int'),
      f('maxsonde', 'Máximo de entradas de frequência (≤ 50)', 'int'),
      f('rxlat', 'Latitude fixa do receptor', 'double'),
      f('rxlon', 'Longitude fixa do receptor', 'double'),
      f('rxalt', 'Altitude fixa do receptor', 'double'),
      f('b2mute', 'Botão 2 (clique médio) muta LED/buzzer (minutos)', 'int'),
    ],
  },
  {
    label: 'Display (OLED/TFT)',
    fields: [
      f('screenfile', 'Config de telas (0=auto; 1-5=predefinido; outro=custom)', 'int'),
      f('display', 'Telas exibidas (scanner, padrão, ...)', 'intlist'),
      f('dispsaver', 'Proteção de tela (0=sempre ligado/1=sempre/2=se sem rx [+10*n: desliga após n s])', 'int'),
      f('dispcontrast', 'Contraste OLED (-1=padrão de fábrica; 0..255)', 'int'),
      f('norx_timeout', 'Timeout sem RX em segundos (-1=desabilitado)', 'int'),
      f('tft_orient', 'Orientação TFT (0/1/2/3); flip OLED: 3', 'int'),
    ],
  },
  {
    label: 'Espectro',
    fields: [
      f('spectrum', 'Espectro ao iniciar (-1=não, 0=sempre, >0=segundos)', 'int'),
      f('startfreq', 'Frequência inicial (MHz, padrão 400)', 'int'),
      f('channelbw', 'Banda do canal (kHz)', 'int'),
      f('marker', 'Marcador de frequência no espectro', 'int'),
      f('noisefloor', 'Piso de ruído do espectro', 'int'),
    ],
  },
  {
    label: 'Receptor / decoders',
    fields: [
      f('freqofs', 'Offset de frequência RX (Hz)', 'int'),
      f('rs41.agcbw', 'RS41 — banda AGC', 'int'),
      f('rs41.rxbw', 'RS41 — banda RX', 'int'),
      f('rs92.rxbw', 'RS92 — banda RX (e AGC)', 'int'),
      f('rs92.alt2d', 'RS92 — altitude padrão em fix 2D', 'int'),
      f('dfm.agcbw', 'DFM — banda AGC', 'int'),
      f('dfm.rxbw', 'DFM — banda RX', 'int'),
      f('m10m20.agcbw', 'M10/M20 — banda AGC', 'int'),
      f('m10m20.rxbw', 'M10/M20 — banda RX', 'int'),
      f('mp3h.agcbw', 'MP3H — banda AGC', 'int'),
      f('mp3h.rxbw', 'MP3H — banda RX', 'int'),
    ],
  },
  {
    label: 'KISS TNC / AXUDP / APRS-TCP',
    fields: [
      f('call', 'Callsign (APRS)', 'string'),
      f('passcode', 'Passcode APRS', 'int'),
      f('kisstnc.active', 'KISS TNC (porta 14590)', 'int', true),
      f('axudp.active', 'AXUDP ativo', 'int'),
      f('axudp.host', 'AXUDP host[:porta]', 'string'),
      f('axudp.ratelimit', 'Limite de taxa AXUDP', 'int'),
      f('tcp.active', 'APRS TCP ativo', 'int'),
      f('tcp.timeout', 'APRS TCP timeout [s] (0=off, 25=on)', 'int'),
      f('tcp.host', 'APRS TCP host[:porta] (padrão 14580)', 'string'),
      f('tcp.host2', 'APRS TCP host2[:porta]', 'string'),
      f('tcp.highrate', 'Limite de taxa APRS TCP', 'int'),
      f('tcp.objcall', 'APRS object call', 'string'),
      f('tcp.beaconsym', 'Símbolo APRS do tracker', 'string'),
      f('tcp.chase', 'Modo de posição APRS (0=off, 1=fixo, 2=chase/GPS, 3=auto)', 'int'),
      f('tcp.comment', 'Comentário de posição APRS', 'string'),
    ],
  },
  {
    label: 'Identidade e canais HTTP diretos',
    fields: [
      f('mqtt.prefix', 'Identidade do receptor — usada em toda URL/chave dos canais HTTP diretos', 'string'),
      f('mqtt.report_interval', 'Intervalo de report periódico (segundos)', 'int'),
      f('mqtt.siteurl', 'Endereço do app (ex.: https://seuapp.vercel.app) — mesmo campo pra report de bateria/sleep/power, config remota e auto-OTA. Vazio desliga tudo.', 'string'),
    ],
  },
  {
    label: 'Chasemapper',
    fields: [
      f('cm.active', 'Chasemapper ativo', 'int'),
      f('cm.host', 'Host UDP do Chasemapper', 'string'),
      f('cm.port', 'Porta UDP do Chasemapper', 'int'),
    ],
  },
  {
    label: 'SondeSeeker',
    fields: [
      f('ss.active', 'SondeSeeker ativo', 'int'),
      f('ss.host', 'Host UDP do SondeSeeker', 'string'),
      f('ss.port', 'Porta UDP do SondeSeeker', 'int'),
    ],
  },
  {
    label: 'SondeHub',
    fields: [
      f('sondehub.active', 'Envio pro SondeHub ativo', 'int'),
      f('sondehub.chase', 'Modo de posição (0=off, 1=fixo, 2=chase/GPS, 3=auto)', 'int'),
      f('sondehub.host', 'Host SondeHub (NÃO ALTERAR)', 'string'),
      f('sondehub.callsign', 'Callsign de uploader', 'string'),
      f('sondehub.antenna', 'Antena (opcional, visível no tracker)', 'string'),
      f('sondehub.email', 'E-mail de contato (opcional)', 'string'),
      f('sondehub.fiactive', 'Importação de frequências ativa', 'int'),
      f('sondehub.fiinterval', 'Intervalo de importação (min, ≥ 5)', 'int'),
      f('sondehub.fimaxdist', 'Distância máxima de importação (km, ≤ 700)', 'int'),
      f('sondehub.fimaxage', 'Idade máxima de importação (h, ≤ 48)', 'double'),
    ],
  },
  {
    label: 'Cartão SD',
    fields: [
      f('sd.cs', 'SD — pino CS', 'int', true),
      f('sd.miso', 'SD — pino MISO/DI', 'int', true),
      f('sd.mosi', 'SD — pino MOSI/DO', 'int', true),
      f('sd.clk', 'SD — pino CLK', 'int', true),
      f('sd.sync', 'SD — intervalo de sync [s]', 'int'),
      f('sd.name', 'SD — nomeação (0=plano, 1=pastas AAMM)', 'int'),
      f('sd.speed', 'SD — velocidade SPI (Hz, 0=padrão)', 'int'),
    ],
  },
  {
    // Renderizada pelo MultiFreqConfigEditor (não campo a campo) — ver
    // FullConfigEditor e docs/MULTI_QRG_GUIDE.md no repo do firmware.
    label: 'Várias frequências',
    fields: [
      f('rx.alternate', 'Revezar por tempo: segundos em cada sonda (0=off)', 'int'),
      f('rx.altframes', 'Revezar por quadros: quadros de cada sonda (0=off; tem prioridade)', 'int'),
      f('rx.altscan', 'Revezamento: segundos esperando sinal num canal vazio', 'int'),
      f('rx.sniff', 'Revezamento: espiar as outras QRGs entre quadros (1=sim, 0=não)', 'int'),
      f('rx.sniffsecs', 'Espiada: segundos com sinal pra ir à outra QRG (1-15)', 'int'),
      f('rx.landlock', 'Trava de pouso: metros acima do receptor (0=off)', 'int'),
    ],
  },
  {
    // Renderizada pelo PowerConfigEditor (não campo a campo) — ver
    // FullConfigEditor. Níveis: 0 Pleno, 1 Econômico, 2 Silencioso,
    // 3 Pulsado, 4 Sono profundo (docs/POWER_MODES_GUIDE.md no repo do firmware).
    label: 'Energia',
    fields: [
      f('power.tz', 'Fuso local em minutos (Natal/BRT: -180)', 'int'),
      f('power.w1start', 'Lançamento 1 — início da janela (min locais desde 00:00)', 'int'),
      f('power.w1dur', 'Lançamento 1 — minutos em Pleno (0=desabilitado)', 'int'),
      f('power.w2start', 'Lançamento 2 — início da janela (min locais desde 00:00)', 'int'),
      f('power.w2dur', 'Lançamento 2 — minutos em Pleno (0=desabilitado)', 'int'),
      f('power.wait', 'Espera por lançamento atrasado após cada janela (min)', 'int'),
      f('power.lvl_wait', 'Nível durante a espera (0-3)', 'int'),
      f('power.lvl_idle', 'Nível no resto do dia (0-3, 4=Sono profundo)', 'int'),
      f('power.report_min', 'Silencioso/Pulsado — minutos entre religadas do WiFi', 'int'),
      f('power.pulse_every', 'Pulsado — segundos por ciclo (10-3600)', 'int'),
      f('power.pulse_listen', 'Pulsado — segundos escutando cada frequência (2-120)', 'int'),
      f('power.wakemargin', 'Sono profundo — minutos de folga pra acordar antes da janela', 'int'),
      f('power.landing_wait', 'Minutos sem sinal antes de encerrar o voo', 'int'),
      f('power.vlow', 'Bateria baixa (V): desce 1 nível fora de voo', 'double'),
      f('power.vcrit', 'Bateria crítica (V): desce mais 1 nível', 'double'),
      f('power.vpanic', 'Proteção da célula (V), 0=off: dorme mesmo em voo', 'double'),
      f('power.vcharge', 'Carregando (V), 0=off: acima disso fica em Pleno', 'double'),
      f('power.boost_auto', 'Turbo automático (0=off, 1=on): Pleno quando há sonda no ar perto', 'int'),
      f('power.boost_km', 'Turbo automático — raio (km)', 'int'),
      f('power.boost_min', 'Duração máxima de um turbo (min)', 'int'),
    ],
  },
  {
    label: 'Firmware / auto-OTA',
    fields: [
      f('ota.auto', 'Auto-OTA pelo app (0=off, 1=on) — atualiza quando a versão publicada é DIFERENTE da instalada, não "mais nova"; deixe 0 enquanto gravar por USB', 'int'),
    ],
  },
  {
    label: 'Hardware / pinos (requer reinício)',
    fields: [
      f('disptype', 'Tipo de display (0=OLED/SSD1306, 1=ILI9225, 2=OLED/SH1106, 3=ILI9341, 4=ILI9342, 5=ST7789, 6=ST7796)', 'int', true),
      f('oled_sda', 'OLED SDA / TFT SDA', 'int', true),
      f('oled_scl', 'OLED SCL / TFT CLK', 'int', true),
      f('oled_rst', 'OLED RST / TFT RST', 'int', true),
      f('tft_rs', 'TFT RS', 'int', true),
      f('tft_cs', 'TFT CS', 'int', true),
      f('tft_spifreq', 'TFT — velocidade SPI', 'int', true),
      f('button_pin', 'Pino do botão 1', 'int', true),
      f('button2_pin', 'Pino do botão 2', 'int', true),
      f('button2_axp', 'Usar botão de força do AXP192 como botão 2', 'int', true),
      f('touch_thresh', 'Limiar do botão touch (0=modo calibração)', 'int'),
      f('power_pout', 'Pino de controle de energia', 'int', true),
      f('led_pout', 'Pino de saída do LED', 'int', true),
      f('gps_rxd', 'GPS — pino RXD (-1 desabilita)', 'int', true),
      f('gps_txd', 'GPS — pino TXD (opcional, só reset)', 'int', true),
      f('batt_adc', 'Pino de medição de bateria', 'int', true),
      f('energy.tx', 'Medidor de energia: pino que avisa as fases (-1 = desligado; no TTGO V2.1 use 4)', 'int', true),
      f('sx1278_ss', 'SX1278 — SS', 'int', true),
      f('sx1278_miso', 'SX1278 — MISO', 'int', true),
      f('sx1278_mosi', 'SX1278 — MOSI', 'int', true),
      f('sx1278_sck', 'SX1278 — SCK', 'int', true),
    ],
  },
]

// Índice plano chave -> metadado, pra lookup O(1) no editor sem varrer seções.
export const RDZ_FIELD_META: Record<string, RdzConfigFieldMeta> = Object.fromEntries(
  RDZ_CONFIG_SECTIONS.flatMap(s => s.fields.map(field => [field.key, field]))
)
