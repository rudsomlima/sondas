// Formato dos dados guardados e enviados (ver ../../docs/PROTOCOLO.md).
// Tudo little-endian, sem preenchimento.
#pragma once
#include <stdint.h>

#define FLAG_SATUROU_CH1 0x01
#define FLAG_SATUROU_CH2 0x02
#define FLAG_SATUROU_CH3 0x04
#define FLAG_CICLOS_PERDIDOS 0x08
#define FLAG_ERRO_I2C 0x10
// Canal sem medição (placa ausente): o site não conta esse trecho como zero.
#define FLAG_SEM_CH1 0x20 // CH2 = 0x40, CH3 = 0x80

struct __attribute__((packed)) Canal {
    uint16_t tensaoMv; // média, no terminal IN-
    int16_t media;     // tensão no resistor, em passos de 5 uV
    int16_t maximo;    // idem, maior leitura da janela
};

// Uma janela de leitura, antes de compactar.
struct __attribute__((packed)) Registro {
    uint32_t tMs; // millis() do início da janela
    uint8_t ciclos;
    uint8_t flags;
    Canal ch[3];
};

// Registros compactados (codec.h). É o que fica na memória e vai ao site.
struct __attribute__((packed)) Bloco {
    uint32_t seq; // número do primeiro registro
    uint32_t tMs; // relógio do primeiro registro
    uint16_t n;   // registros no bloco
    uint16_t len; // bytes usados em dados
    uint8_t dados[1012];
};

struct __attribute__((packed)) Evento {
    uint32_t seq;
    uint32_t tMs;   // millis() da chegada no medidor
    char texto[56]; // corpo da mensagem do receptor, terminado em zero
};

struct __attribute__((packed)) Cabecalho {
    char magic[4]; // "EMD2"
    uint32_t bootId;
    uint32_t agoraMs;  // millis() na hora do envio
    uint64_t epochMs;  // hora real na hora do envio; 0 = sem NTP
    uint32_t shuntUohm[3];
    uint16_t nEventos;
    uint16_t nBlocos;
    uint32_t ciclosPerdidos; // acumulados desde o boot
    uint32_t registrosDescartados;
    uint32_t eventosDescartados;
    uint32_t errosI2c;
};

static_assert(sizeof(Bloco) == 1024, "formato do bloco mudou");
static_assert(sizeof(Evento) == 64, "formato do evento mudou");
static_assert(sizeof(Cabecalho) == 52, "formato do cabecalho mudou");
