// Lê com o código do site os blocos feitos pelo firmware e compara tudo.
import { readFileSync } from 'node:fs'
import { cadaRegistro } from '../../../app/lib/energia/protocolo.ts'

const [bin, csv] = process.argv.slice(2)
const buf = readFileSync(bin)
const esperado = readFileSync(csv, 'utf8').trim().split(/\r?\n/)
let linha = 0
for (let o = 0; o < buf.length;) {
  const len = buf.readUInt16LE(o + 10)
  const bloco = { seq: buf.readUInt32LE(o), tMs: buf.readUInt32LE(o + 4), n: buf.readUInt16LE(o + 8), dados: buf.subarray(o + 12, o + 12 + len) }
  cadaRegistro(bloco, (r, i) => {
    const lido = [bloco.seq + i, r.tMs, r.ciclos, r.flags, ...r.v].join()
    if (lido !== esperado[linha]) throw new Error(`registro ${linha}: ${lido} != ${esperado[linha]}`)
    linha++
  })
  o += 12 + len
}
if (linha !== esperado.length) throw new Error(`${linha} registros lidos, esperava ${esperado.length}`)
console.log(`${linha} registros iguais no site e no firmware`)
