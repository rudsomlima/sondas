// Compactação sem perdas dos registros (ver ../../docs/PROTOCOLO.md).
// Cada registro guarda só a diferença em relação ao anterior do mesmo bloco, e
// cada bloco começa do zero, então pode ser lido (ou perdido) sozinho.
// Sem dependência do Arduino: é testado no computador (../teste).
#pragma once
#include "dados.h"
#include <string.h>

namespace codec {

struct Estado {
    uint32_t tMs = 0;
    int32_t v[9] = {0};
    uint8_t ciclos = 0, flags = 0;
};

static const unsigned MAIOR_REGISTRO = 5 + 5 + 2 + 9 * 3;

inline uint8_t *varint(uint8_t *p, uint32_t x) {
    while (x >= 128) {
        *p++ = (uint8_t)(x | 128);
        x >>= 7;
    }
    *p++ = (uint8_t)x;
    return p;
}

// Tensão, média e máximo de cada canal. O máximo é sempre uma leitura crua do
// sensor, múltipla de 8, por isso é dividido sem perder nada.
inline void valores(const Registro &r, int32_t v[9]) {
    for (int c = 0; c < 3; c++) {
        v[3 * c] = r.ch[c].tensaoMv;
        v[3 * c + 1] = r.ch[c].media;
        v[3 * c + 2] = r.ch[c].maximo / 8;
    }
}

// Acrescenta r ao bloco. Devolve false se não couber: feche o bloco e repita.
inline bool acrescentar(Bloco &b, Estado &e, const Registro &r, uint32_t seq) {
    if (b.n == 0) {
        b.seq = seq;
        b.tMs = r.tMs;
        b.len = 0;
        e = Estado();
        e.tMs = r.tMs;
    }
    if (b.len + MAIOR_REGISTRO > sizeof(b.dados)) return false;

    int32_t v[9];
    valores(r, v);
    uint8_t nib[10] = {0};
    uint32_t sobra[9];
    int nSobras = 0;
    nib[0] = (r.ciclos != e.ciclos ? 1 : 0) | (r.flags != e.flags ? 2 : 0);
    for (int i = 0; i < 9; i++) {
        int32_t d = v[i] - e.v[i];
        uint32_t z = d >= 0 ? (uint32_t)d * 2 : (uint32_t)(-d) * 2 - 1; // zigzag
        if (z < 15) {
            nib[i + 1] = z;
        } else {
            nib[i + 1] = 15;
            sobra[nSobras++] = z - 15;
        }
        e.v[i] = v[i];
    }

    uint8_t *p = varint(b.dados + b.len, r.tMs - e.tMs);
    for (int i = 0; i < 10; i += 2) *p++ = nib[i] | (nib[i + 1] << 4);
    if (nib[0] & 1) *p++ = r.ciclos;
    if (nib[0] & 2) *p++ = r.flags;
    for (int i = 0; i < nSobras; i++) p = varint(p, sobra[i]);

    e.tMs = r.tMs;
    e.ciclos = r.ciclos;
    e.flags = r.flags;
    b.len = p - b.dados;
    b.n++;
    return true;
}

} // namespace codec
