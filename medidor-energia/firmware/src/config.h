#pragma once
#include <stdint.h>

// Pinos (ver ../../hardware/esquema.svg)
#define PIN_INA_SDA 8
#define PIN_INA_SCL 9
#define PIN_OLED_SDA 4
#define PIN_OLED_SCL 5
#define PIN_RX_RECEPTOR 16
#define PIN_BOTAO 0 // botão BOOT da placa

// Resistores de medição do módulo, em micro-ohms: CH1 painel, CH2 bateria,
// CH3 receptor. 100000 = o R100 original (mede até 1,638 A).
static const uint32_t SHUNT_UOHM[3] = {100000, 100000, 100000};

#define INA_ADDR 0x40
#define REGISTRO_MS 100          // duração de cada registro
#define ENVIO_MS 60000UL         // intervalo entre envios ao site
#define BAUD_RECEPTOR 115200

#define BUFFER_BLOCOS 7000       // 7 MB na PSRAM (ver README: horas guardadas)
#define BUFFER_EVENTOS 4096
#define LOTE_BLOCOS 64           // máximo por envio
#define LOTE_EVENTOS 200
