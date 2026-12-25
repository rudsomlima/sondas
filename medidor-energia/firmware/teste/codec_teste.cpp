// Teste no computador: g++ -O2 codec_teste.cpp -o t && ./t saida.bin esperado.csv
// Gera leituras parecidas com as reais (e extremos), compacta e grava os blocos
// e os valores originais, para o decodificador do site conferir.
#include "../src/codec.h"
#include <stdio.h>
#include <stdlib.h>

static int ruido(int a) { return rand() % (2 * a + 1) - a; }

int main(int argc, char **argv) {
    if (argc < 3) return 2;
    FILE *bin = fopen(argv[1], "wb"), *csv = fopen(argv[2], "w");
    static Bloco b;
    codec::Estado e;
    b.n = 0;
    uint32_t t = 0xFFFFF000u, bytes = 0; // passa pela virada do relógio
    const int N = 60000;
    for (int i = 0; i < N; i++) {
        Registro r;
        t += 100 + rand() % 8;
        r.tMs = t;
        r.ciclos = 15 + (rand() % 20 == 0);
        r.flags = rand() % 500 == 0 ? rand() % 32 : 0;
        const int base[3] = {16000, -3000, 1800}; // 800 mA, -150 mA, 90 mA
        for (int c = 0; c < 3; c++) {
            int media = base[c] + ruido(20);
            int maximo = ((media + 40 + rand() % 40) / 8) * 8;
            r.ch[c].tensaoMv = 3900 + ruido(6);
            r.ch[c].media = media;
            r.ch[c].maximo = maximo;
            if (i % 997 == 0) { // extremos
                r.ch[c].tensaoMv = c * 13000;
                r.ch[c].media = c == 1 ? -32768 : 32760;
                r.ch[c].maximo = c == 1 ? -32768 : 32760;
            }
        }
        if (!codec::acrescentar(b, e, r, i)) {
            fwrite(&b, 1, 12 + b.len, bin);
            bytes += 12 + b.len;
            b.n = 0;
            codec::acrescentar(b, e, r, i);
        }
        fprintf(csv, "%d,%u,%u,%u", i, (unsigned)r.tMs, r.ciclos, r.flags);
        for (int c = 0; c < 3; c++) fprintf(csv, ",%u,%d,%d", r.ch[c].tensaoMv, r.ch[c].media, r.ch[c].maximo);
        fprintf(csv, "\n");
    }
    fwrite(&b, 1, 12 + b.len, bin);
    bytes += 12 + b.len;
    printf("%d registros, %u bytes, %.2f bytes por registro\n", N, (unsigned)bytes, (double)bytes / N);
    fclose(bin);
    fclose(csv);
    return 0;
}
