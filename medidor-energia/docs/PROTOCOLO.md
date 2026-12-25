# Protocolo do medidor

Fonte da verdade: `firmware/src/dados.h` e `firmware/src/main.cpp`.

## Receptor → medidor (UART, 115200 8N1)

Uma linha por aviso:

```
$<corpo>*HH\n
```

`HH` é o XOR, em hexadecimal, de todos os caracteres do corpo (até 55). O
medidor não interpreta o texto: guarda com o instante de chegada, e o site
interpreta (`app/lib/energia/analise.ts`).

| Corpo | Quando |
|---|---|
| `B` | o receptor ligou ou acordou do sono profundo |
| `S n=N p=P w=W c=C` | estado, quando muda e a cada 10 s: nível 0–3, período (0 voo, 1 janela, 2 espera, 3 resto), WiFi ligado 0/1, MHz |
| `Z pulso` / `A` | início e fim do cochilo do Pulsado |
| `Z fundo` | vai entrar em sono profundo |
| `H 1` / `H 0` | começo e fim de um envio ao app |

No firmware do receptor: `RX_FSK/src/energy.cpp`, ligado pela opção `energy.tx`
(pino; `-1` = desligado).

## Medidor → site

`POST /api/energy-meter`, `Content-Type: application/octet-stream`, sem senha.
Little-endian, sem preenchimento:
`Cabecalho (52 B)`, `nEventos × Evento (64 B)`, `nBlocos × Bloco (12 + len B)`.

| Cabeçalho | Tipo | Significado |
|---|---|---|
| magic | 4 bytes | `EMD2` |
| bootId | u32 | sorteado a cada vez que o medidor liga |
| agoraMs | u32 | relógio interno no envio |
| epochMs | u64 | hora real no envio (ms); 0 = ainda sem NTP (vale a do servidor) |
| shuntUohm | 3 × u32 | resistor de cada canal, em µΩ |
| nEventos, nBlocos | u16 | quantidades neste lote |
| ciclosPerdidos, registrosDescartados, eventosDescartados, errosI2c | u32 | acumulados desde que ligou |

Evento: `seq u32`, `tMs u32`, `texto char[56]` (terminado em zero).

### Bloco de registros

`seq u32` (número do primeiro registro), `tMs u32` (relógio dele), `n u16`,
`len u16`, e `len` bytes (até 1012). Cada registro é uma janela de ~100 ms e
guarda só a **diferença** para o anterior do mesmo bloco; o primeiro parte de
zero. Sem perdas (`firmware/src/codec.h`, lido por `protocolo.ts`):

1. `varint`: milissegundos desde o registro anterior;
2. 5 bytes = 10 meios-bytes (o baixo primeiro): o primeiro é o controle
   (bit 0: vem `ciclos`; bit 1: vem `flags`), os outros 9 são as diferenças em
   zigzag de `tensão, média, máximo/8` dos canais 1 a 3 (15 = ver o item 4);
3. `ciclos u8` e `flags u8`, só se indicados;
4. para cada meio-byte 15, um `varint` com a diferença menos 15.

`varint` = 7 bits por byte, menos significativos primeiro, bit 7 = continua.
`tensão` em mV; `média` e `máximo` = tensão no resistor em passos de 5 µV.
`flags`: bits 0–2 CH1–CH3 saturou; 3 ciclos perdidos; 4 erro I2C; 5–7 CH1–CH3
não medido.

- Corrente (mA) = valor × 5000 / shuntUohm.
- Hora real de um item = `epochMs − (uint32)(agoraMs − tMs)`.
- CH2 positivo = bateria carregando.

### Resposta

```json
{"ok": true, "enabled": true}
```

Sem `"ok":true` o medidor mantém o lote e tenta de novo em 30 s. O site ignora
repetições pelo `seq` de cada `bootId`. `enabled` liga ou desliga a medição.

## No servidor

Arquivos em `DATA_DIR/energia/` (`app/lib/energia/store.ts`): detalhe
por 7 dias, depois só o resumo por minuto (400 dias), teto de 300 MB. Envio
limitado a 79 KB por vez e 240 por minuto.

## Sensores

O formato é o mesmo para os dois. Para o site, a corrente em mA é sempre
`valor × 5000 / resistor_uohm`.

- **INA3221:** o valor é a tensão no resistor em passos de 5 µV, e o resistor
  enviado é o real.
- **INA228:** o valor é a tensão em passos de 1,25 µV, e o resistor enviado é o
  equivalente, 4 vezes o real (15 mΩ → 60000). Assim o site não precisa saber
  qual sensor mediu.

Canal sem medição (placa ausente) vai zerado e com o bit `0x20` (CH1), `0x40`
(CH2) ou `0x80` (CH3) nas marcas do registro. O site não o conta nas médias nem
na calibração.
