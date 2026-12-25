// Leva o resistor do INA228 para um dos três caminhos, com MOSFETs no negativo.
// Sem energia no medidor, todos os caminhos ficam ligados direto.
#pragma once
#include <Arduino.h>
#include "config.h"

namespace comutador {

inline void iniciar() {
    for (int c = 0; c < 3; c++) {
        pinMode(PIN_SERIE[c], OUTPUT);
        digitalWrite(PIN_SERIE[c], LOW);
        pinMode(PIN_DIRETO_OFF[c], OUTPUT);
        digitalWrite(PIN_DIRETO_OFF[c], LOW);
    }
}

// canal 0..2, ou -1 para nenhum. A ordem garante que o caminho nunca abre:
// primeiro o novo trajeto liga, depois o antigo desliga.
inline void selecionar(int canal) {
    static int atual = -1;
    if (canal == atual) return;
    if (atual >= 0) {
        digitalWrite(PIN_DIRETO_OFF[atual], LOW);
        delay(2);
        digitalWrite(PIN_SERIE[atual], LOW);
    }
    if (canal >= 0) {
        digitalWrite(PIN_SERIE[canal], HIGH);
        delay(2);
        digitalWrite(PIN_DIRETO_OFF[canal], HIGH);
        delay(2);
    }
    atual = canal;
}

} // namespace comutador
