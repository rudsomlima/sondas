// Acesso direto aos registradores do INA3221.
#pragma once
#include <Arduino.h>
#include <Wire.h>

namespace ina {

// 3 canais, sem média, 1,1 ms por conversão, tensão e corrente contínuas:
// um ciclo completo a cada ~6,6 ms.
constexpr uint16_t CFG_MEDINDO = 0x7127;
constexpr uint16_t CFG_DESLIGADO = 0x7120;
constexpr uint32_t CICLO_NOMINAL_US = 6600;

constexpr uint8_t REG_CONFIG = 0x00;
constexpr uint8_t REG_MASK = 0x0F; // bit 0 = conversão pronta (zera ao ler)
constexpr uint8_t REG_FABRICANTE = 0xFE;

inline bool ler(uint8_t addr, uint8_t reg, uint16_t &valor) {
    Wire.beginTransmission(addr);
    Wire.write(reg);
    if (Wire.endTransmission(false) != 0) return false;
    if (Wire.requestFrom(addr, (uint8_t)2) != 2) return false;
    uint8_t alto = Wire.read(), baixo = Wire.read();
    valor = (uint16_t)alto << 8 | baixo;
    return true;
}

inline bool escrever(uint8_t addr, uint8_t reg, uint16_t valor) {
    Wire.beginTransmission(addr);
    Wire.write(reg);
    Wire.write(valor >> 8);
    Wire.write(valor & 0xFF);
    return Wire.endTransmission() == 0;
}

inline bool presente(uint8_t addr) {
    uint16_t id;
    return ler(addr, REG_FABRICANTE, id) && id == 0x5449;
}

// Canal 0..2: registradores 1/2, 3/4 e 5/6 (tensão no resistor / no barramento).
inline bool lerCanal(uint8_t addr, int canal, int16_t &shunt, uint16_t &busMv) {
    uint16_t s, b;
    if (!ler(addr, 1 + 2 * canal, s) || !ler(addr, 2 + 2 * canal, b)) return false;
    shunt = (int16_t)(s & 0xFFF8); // passos de 5 uV
    int16_t bus = (int16_t)(b & 0xFFF8); // já em mV
    busMv = bus > 0 ? bus : 0;
    return true;
}

} // namespace ina
