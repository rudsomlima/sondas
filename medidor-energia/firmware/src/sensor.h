// Escolhe o sensor ligado: até três INA228 (um por medição) ou um INA3221.
#pragma once
#include "comutador.h"
#include "config.h"
#include "ina228.h"
#include "ina3221.h"

namespace sensor {

enum Tipo : uint8_t { NENHUM, INA3221, INA228 };

struct Sensor {
    volatile Tipo tipo = NENHUM;
    volatile uint8_t canais = 0; // bit c ligado = canal c existe
    bool variasPlacas = false; // já respondeu mais de uma INA228
    uint8_t endereco[3] = {INA228_ADDR[0], INA228_ADDR[1], INA228_ADDR[2]};
    // Com uma placa INA228 só: o que ela está medindo (0 painel, 1 bateria,
    // 2 receptor). Escolhido no botão.
    volatile uint8_t papel = 2;
    // Resistor de cada canal, na unidade que o site espera (ver ina228_conv.h).
    uint32_t shunt[3] = {SHUNT_UOHM[0], SHUNT_UOHM[1], SHUNT_UOHM[2]};

    uint32_t cicloNominalUs() const { return tipo == INA228 ? ina228::CICLO_NOMINAL_US : ina::CICLO_NOMINAL_US; }

    // Procura e liga o sensor. Um INA228 que não responder fica zerado.
    bool iniciar() {
        uint8_t achados = 0;
        for (int c = 0; c < 3; c++) {
            endereco[c] = INA228_ADDR[c];
            if (ina228::presente(endereco[c]) && ina228::configurar(endereco[c])) achados |= 1 << c;
        }
        if (tipo == INA3221) achados = 0; // não troca de sensor sem reiniciar: a fila guarda leituras dele
        if (achados) {
            // Uma placa só, em qualquer endereço, vale pelo canal escolhido. Mas
            // se já havia várias, as outras falharam: esta continua no seu canal.
            if (__builtin_popcount(achados) > 1) variasPlacas = true;
            if (!variasPlacas) {
                endereco[papel] = INA228_ADDR[__builtin_ctz(achados)];
                achados = 1 << papel;
#ifdef COMUTADOR
                comutador::selecionar(papel);
#endif
            }
            tipo = INA228;
            canais = achados;
            for (int c = 0; c < 3; c++) shunt[c] = ina228::resistorEquivalente(SHUNT_INA228_UOHM[c]);
            return true;
        }
        if (tipo != INA228 && ina::presente(INA_ADDR) && ina::escrever(INA_ADDR, ina::REG_CONFIG, ina::CFG_MEDINDO)) {
            tipo = INA3221;
            canais = 7;
            for (int c = 0; c < 3; c++) shunt[c] = SHUNT_UOHM[c];
            return true;
        }
        return false;
    }

    // Ajuda a achar erro de ligação: mostra no serial quem responde no I2C.
    void listarBarramento() const {
        Serial.print("Sensor nao encontrado. Enderecos que respondem:");
        int n = 0;
        for (uint8_t a = 0x08; a < 0x78; a++) {
            Wire.beginTransmission(a);
            if (Wire.endTransmission() != 0) continue;
            Serial.printf(" 0x%02X", a);
            n++;
        }
        Serial.println(n ? "" : " nenhum (confira 3V3, GND, SDA e SCL)");
    }

    void desligar() {
#ifdef COMUTADOR
        comutador::selecionar(-1);
#endif
        if (tipo == INA3221) ina::escrever(INA_ADDR, ina::REG_CONFIG, ina::CFG_DESLIGADO);
        for (int c = 0; tipo == INA228 && c < 3; c++) {
            if (canais & (1 << c)) ina::escrever(endereco[c], ina228::REG_ADC_CONFIG, ina228::ADC_DESLIGADO);
        }
    }

    // Há conversão nova? Com três INA228, quem marca o ritmo é o primeiro; os
    // outros entregam a última leitura deles. Devolve false em erro de I2C.
    bool pronto(bool &novo) const {
        uint16_t v = 0;
        bool ok;
        if (tipo == INA228) {
            ok = ina::ler(endereco[__builtin_ctz(canais)], ina228::REG_DIAG, v);
            novo = v & 0x02;
        } else {
            ok = ina::ler(INA_ADDR, ina::REG_MASK, v);
            novo = v & 0x01;
        }
        return ok;
    }

    bool umaPlaca() const { return tipo == INA228 && __builtin_popcount(canais) == 1; }

    bool lerCanal(int c, int16_t &tensaoShunt, uint16_t &busMv) const {
        if (tipo == INA3221) return ina::lerCanal(INA_ADDR, c, tensaoShunt, busMv);
        if (canais & (1 << c)) {
            if (!ina228::lerCanal(endereco[c], tensaoShunt, busMv)) return false;
#ifdef COMUTADOR
            // No negativo, a geração do painel aparece com sinal trocado, e o
            // VBUS fica preso à bateria: a tensão do painel vem do divisor.
            if (c == 0) {
                tensaoShunt = tensaoShunt == INT16_MIN ? INT16_MAX : -tensaoShunt;
                busMv = analogReadMilliVolts(PIN_V_PAINEL) * DIVISOR_PAINEL_NUM / DIVISOR_PAINEL_DEN;
            }
#endif
            return true;
        }
        tensaoShunt = 0;
        busMv = 0;
        return true;
    }
};

} // namespace sensor
