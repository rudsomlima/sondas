#pragma once
#include <stdint.h>

// Pinos (ver ../../hardware/README.md)
#define PIN_INA_SDA 8
#define PIN_INA_SCL 9
#define PIN_OLED_SDA 4
#define PIN_OLED_SCL 5
// TFT ST7789 (só no ambiente esp32s3-n16r8-tft). No módulo, SCL e SDA são o
// relógio e os dados do SPI, não I2C.
#define PIN_TFT_SCLK 12
#define PIN_TFT_MOSI 11
#define PIN_TFT_CS 10
#define PIN_TFT_DC 13
#define PIN_TFT_RST 14
#define PIN_TFT_BLK 21
#define PIN_RX_RECEPTOR 16

// Comutador de MOSFETs (ambientes *-comutado). Índices: painel, bateria,
// receptor.
static const uint8_t PIN_SERIE[3] = {6, 7, 15};        // nível alto: passa pelo resistor
static const uint8_t PIN_DIRETO_OFF[3] = {17, 18, 47}; // nível alto: abre o caminho direto
#define PIN_V_PAINEL 1             // tensão do painel por divisor 100k / 47k
#define DIVISOR_PAINEL_NUM 147
#define DIVISOR_PAINEL_DEN 47
#define RODIZIO_MS 10000           // no modo Auto, tempo em cada medição
#define PIN_BOTAO 0 // botão BOOT da placa

#define NOME_NA_REDE "medidor" // página local: http://medidor.local

// Resistores de medição do módulo INA3221, em micro-ohms: CH1 painel, CH2 bateria,
// CH3 receptor. 100000 = o R100 original (mede até 1,638 A); com outro R100
// soldado por cima, 50000 (até 3,276 A).
static const uint32_t SHUNT_UOHM[3] = {100000, 100000, 100000};

#define INA_ADDR 0x40 // INA3221

// INA228 (uma placa por medição, mesma ordem: painel, bateria, receptor).
// Endereço pelos jumpers A0/A1 da placa: nenhum, A0, A1.
static const uint8_t INA228_ADDR[3] = {0x40, 0x41, 0x44};
// Resistor da placa: 15 mOhm na Adafruit 5832 (mede até 2,73 A).
static const uint32_t SHUNT_INA228_UOHM[3] = {15000, 15000, 15000};
#define REGISTRO_MS 100          // duração de cada registro
#define ENVIO_MS 60000UL         // intervalo entre envios ao site
#define BAUD_RECEPTOR 115200

#define BUFFER_BLOCOS 7000       // 7 MB na PSRAM (ver README: horas guardadas)
#define BUFFER_EVENTOS 4096
#define LOTE_BLOCOS 64           // máximo por envio
#define LOTE_EVENTOS 200
