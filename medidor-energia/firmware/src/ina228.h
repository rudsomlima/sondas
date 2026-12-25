// Acesso direto aos registradores do INA228 (um canal por placa).
#pragma once
#include "ina228_conv.h"
#include "ina3221.h" // ina::ler e ina::escrever (registradores de 16 bits)

namespace ina228 {

constexpr uint8_t REG_CONFIG = 0x00;
constexpr uint8_t REG_ADC_CONFIG = 0x01;
constexpr uint8_t REG_VSHUNT = 0x04;
constexpr uint8_t REG_VBUS = 0x05;
constexpr uint8_t REG_DIAG = 0x0B; // bit 1 = conversão pronta (zera ao ler)
constexpr uint8_t REG_FABRICANTE = 0x3E;
constexpr uint8_t REG_MODELO = 0x3F;

constexpr uint16_t CFG_RESET = 0x8000;
constexpr uint16_t CFG_FAIXA_40MV = 0x0010; // ADCRANGE = 1
// Tensão no resistor (4,12 ms) e no barramento (540 us), contínuas, sem média:
// um ciclo completo a cada ~4,66 ms.
constexpr uint16_t ADC_MEDINDO = 0xB9E8;
constexpr uint16_t ADC_DESLIGADO = 0x0000;
constexpr uint32_t CICLO_NOMINAL_US = 4660;

inline bool presente(uint8_t addr) {
    uint16_t fabricante, modelo;
    return ina::ler(addr, REG_FABRICANTE, fabricante) && fabricante == 0x5449 &&
           ina::ler(addr, REG_MODELO, modelo) && (modelo >> 4) == 0x228;
}

inline bool configurar(uint8_t addr) {
    if (!ina::escrever(addr, REG_CONFIG, CFG_RESET)) return false;
    delay(1);
    return ina::escrever(addr, REG_CONFIG, CFG_FAIXA_40MV) && ina::escrever(addr, REG_ADC_CONFIG, ADC_MEDINDO);
}

inline bool ler24(uint8_t addr, uint8_t reg, int32_t &valor) {
    Wire.beginTransmission(addr);
    Wire.write(reg);
    if (Wire.endTransmission(false) != 0) return false;
    if (Wire.requestFrom(addr, (uint8_t)3) != 3) return false;
    uint8_t b0 = Wire.read(), b1 = Wire.read(), b2 = Wire.read();
    valor = valor20(b0, b1, b2);
    return true;
}

inline bool lerCanal(uint8_t addr, int16_t &tensaoShunt, uint16_t &bus) {
    int32_t s, b;
    if (!ler24(addr, REG_VSHUNT, s) || !ler24(addr, REG_VBUS, b)) return false;
    tensaoShunt = shunt(s);
    bus = busMv(b);
    return true;
}

} // namespace ina228
