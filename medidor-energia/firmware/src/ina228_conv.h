// Conversão das leituras do INA228 para as unidades do registro.
// Sem dependência do Arduino: é testado no computador (../teste).
#pragma once
#include <stdint.h>

namespace ina228 {

// A tensão no resistor é guardada em passos de 1,25 uV (no INA3221 são 5 uV):
// assim a faixa de +-40,96 mV cabe inteira em 16 bits.
constexpr uint32_t PASSO_NV = 1250;

// Registrador de 24 bits, com o valor de 20 bits com sinal nos bits 23..4.
inline int32_t valor20(uint8_t b0, uint8_t b1, uint8_t b2) {
    int32_t v = (int32_t)((uint32_t)b0 << 24 | (uint32_t)b1 << 16 | (uint32_t)b2 << 8);
    return v >> 12;
}

// VSHUNT com ADCRANGE = 1: 78,125 nV por passo, ou 1/16 de 1,25 uV.
inline int16_t shunt(int32_t cru) {
    int32_t v = (cru + 8) >> 4;
    return v > INT16_MAX ? INT16_MAX : v;
}

// VBUS: 195,3125 uV por passo.
inline uint16_t busMv(int32_t cru) {
    if (cru <= 0) return 0;
    uint32_t mv = ((uint32_t)cru * 25 + 64) / 128;
    return mv > UINT16_MAX ? UINT16_MAX : mv;
}

// O site converte com "passos de 5 uV / resistor". Como o passo aqui é 4 vezes
// menor, o resistor enviado é o equivalente: 4 vezes o real.
inline uint32_t resistorEquivalente(uint32_t uohm) { return uohm * (5000 / PASSO_NV); }

} // namespace ina228
