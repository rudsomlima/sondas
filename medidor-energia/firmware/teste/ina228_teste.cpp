// Teste da conversão do INA228: g++ -std=c++11 ina228_teste.cpp -o t && ./t
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include "../src/ina228_conv.h"

int main() {
    using namespace ina228;
    assert(valor20(0x00, 0x00, 0x10) == 1);
    assert(valor20(0xFF, 0xFF, 0xF0) == -1);
    assert(valor20(0x7F, 0xFF, 0xF0) == 524287);
    assert(valor20(0x80, 0x00, 0x00) == -524288);
    assert(shunt(524287) == INT16_MAX && shunt(-524288) == INT16_MIN);

    // Corrente calculada como no site: passos * 5000 / resistor = mA.
    uint32_t eq = resistorEquivalente(15000);
    for (int ma = -2700; ma <= 2700; ma += 7) {
        int32_t cru = lround(ma * 0.015 / 1000 / 78.125e-9);
        double lido = shunt(cru) * 5000.0 / eq;
        assert(fabs(lido - ma) < 0.1);
    }
    for (int mv = 0; mv <= 26000; mv += 13) {
        int32_t cru = lround(mv / 0.1953125);
        assert(fabs((double)busMv(cru) - mv) <= 1);
    }
    puts("INA228: conversao ok");
    return 0;
}
