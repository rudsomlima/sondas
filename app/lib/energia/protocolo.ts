/**
 * Formato binário do medidor de energia (medidor-energia/docs/PROTOCOLO.md).
 * Sem imports, para poder ser testado sozinho.
 */
export const CABECALHO_B = 52
export const EVENTO_B = 64
export const BLOCO_CAB_B = 12
export const BLOCO_DADOS_MAX = 1012
/** Lote máximo que o firmware envia: 200 eventos + 64 blocos. */
export const CORPO_MAX = CABECALHO_B + 200 * EVENTO_B + 64 * (BLOCO_CAB_B + BLOCO_DADOS_MAX)

export interface Cabecalho {
  bootId: number
  agoraMs: number
  epochMs: number
  shuntUohm: [number, number, number]
  nEventos: number
  nBlocos: number
  ciclosPerdidos: number
  registrosDescartados: number
  eventosDescartados: number
  errosI2c: number
}
export interface Evento { seq: number; tMs: number; texto: string }
export interface Bloco { seq: number; tMs: number; n: number; dados: Uint8Array }
/** v = [tensãoMv, média, máximo] de cada canal, em sequência (9 valores). */
export interface Registro { tMs: number; ciclos: number; flags: number; v: Int32Array }

export function lerCorpo(buf: Uint8Array): { cab: Cabecalho; eventos: Evento[]; blocos: Bloco[] } {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  if (buf.length < CABECALHO_B || String.fromCharCode(buf[0], buf[1], buf[2], buf[3]) !== 'EMD2') throw new Error('formato desconhecido')
  const u32 = (o: number) => dv.getUint32(o, true)
  const cab: Cabecalho = {
    bootId: u32(4),
    agoraMs: u32(8),
    epochMs: u32(12) + u32(16) * 2 ** 32,
    shuntUohm: [u32(20), u32(24), u32(28)],
    nEventos: dv.getUint16(32, true),
    nBlocos: dv.getUint16(34, true),
    ciclosPerdidos: u32(36),
    registrosDescartados: u32(40),
    eventosDescartados: u32(44),
    errosI2c: u32(48),
  }
  let o = CABECALHO_B
  const eventos: Evento[] = []
  for (let i = 0; i < cab.nEventos; i++, o += EVENTO_B) {
    if (o + EVENTO_B > buf.length) throw new Error('corpo truncado')
    let texto = ''
    for (let j = o + 8; j < o + EVENTO_B && buf[j]; j++) texto += String.fromCharCode(buf[j])
    eventos.push({ seq: u32(o), tMs: u32(o + 4), texto })
  }
  const blocos: Bloco[] = []
  for (let i = 0; i < cab.nBlocos; i++) {
    if (o + BLOCO_CAB_B > buf.length) throw new Error('corpo truncado')
    const n = dv.getUint16(o + 8, true)
    const len = dv.getUint16(o + 10, true)
    if (len > BLOCO_DADOS_MAX || o + BLOCO_CAB_B + len > buf.length) throw new Error('bloco inválido')
    blocos.push({ seq: u32(o), tMs: u32(o + 4), n, dados: buf.subarray(o + BLOCO_CAB_B, o + BLOCO_CAB_B + len) })
    o += BLOCO_CAB_B + len
  }
  if (o !== buf.length) throw new Error('sobra no corpo')
  return { cab, eventos, blocos }
}

/**
 * Descompacta um bloco, chamando `cada` para cada registro. O objeto passado é
 * reaproveitado: copie o que quiser guardar.
 */
export function cadaRegistro(b: Bloco, cada: (r: Registro, i: number) => void): void {
  const d = b.dados
  let o = 0
  const byte = () => {
    if (o >= d.length) throw new Error('bloco truncado')
    return d[o++]
  }
  const varint = () => {
    let x = 0
    for (let mult = 1; mult < 2 ** 35; mult *= 128) {
      const c = byte()
      x += (c & 127) * mult
      if (c < 128) return x
    }
    throw new Error('varint inválido')
  }
  const r: Registro = { tMs: b.tMs, ciclos: 0, flags: 0, v: new Int32Array(9) }
  const nib = new Array<number>(10)
  // v[3c+2] é o máximo, guardado dividido por 8 (ver codec.h).
  const acum = new Int32Array(9)
  for (let i = 0; i < b.n; i++) {
    r.tMs = (r.tMs + varint()) >>> 0
    for (let k = 0; k < 10; k += 2) {
      const c = byte()
      nib[k] = c & 15
      nib[k + 1] = c >> 4
    }
    if (nib[0] & 1) r.ciclos = byte()
    if (nib[0] & 2) r.flags = byte()
    for (let k = 0; k < 9; k++) {
      let z = nib[k + 1]
      if (z === 15) z += varint()
      acum[k] += z % 2 ? -(z + 1) / 2 : z / 2
      r.v[k] = k % 3 === 2 ? acum[k] * 8 : acum[k]
    }
    cada(r, i)
  }
}
