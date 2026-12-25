// Tela do medidor: OLED SSD1306 (padrão) ou TFT ST7789 2.0" (ambientes *-tft).
// As duas mostram as mesmas páginas; o TFT desenha a principal em destaque.
#pragma once
#include <Arduino.h>
#include "config.h"

#ifdef TELA_ST7789
#include <Adafruit_ST7789.h>
#include <SPI.h>
#else
#include <U8g2lib.h>
#include <Wire.h>
#endif

namespace tela {

constexpr int LINHAS = 5;
constexpr int COLUNAS = 21;
typedef char Texto[LINHAS][COLUNAS + 1];

// Conteúdo da página principal.
struct Agora {
    const char *nome[3];
    bool medido[3];
    float volts[3], ma[3];
    char rodape[32]; // só as primeiras COLUNAS aparecem
};

#ifdef TELA_ST7789
static SPIClass spi(FSPI);
static Adafruit_ST7789 tft(&spi, PIN_TFT_CS, PIN_TFT_DC, PIN_TFT_RST);
// Mesmas cores dos canais no site: painel, bateria, receptor.
static const uint16_t COR[3] = {0x3C3C, 0xDAC4, 0x1CEE};
static int8_t desenho = -1; // o que está na tela: 0 texto, 1 página principal

inline void iniciar() {
    spi.begin(PIN_TFT_SCLK, -1, PIN_TFT_MOSI, PIN_TFT_CS);
    tft.init(240, 320);
    tft.setSPISpeed(40000000);
    tft.setRotation(1); // deitada, 320 x 240
    tft.fillScreen(ST77XX_BLACK);
    tft.setTextWrap(false);
    pinMode(PIN_TFT_BLK, OUTPUT);
    digitalWrite(PIN_TFT_BLK, HIGH);
}

// Limpa a tela só ao mudar de tipo de página: não pisca.
inline bool trocou(int8_t novo) {
    if (desenho == novo) return false;
    desenho = novo;
    tft.fillScreen(ST77XX_BLACK);
    return true;
}

inline void escrever(int x, int y, uint8_t tamanho, uint16_t cor, const char *s) {
    tft.setTextSize(tamanho);
    tft.setTextColor(cor, ST77XX_BLACK); // com fundo: escreve por cima do anterior
    tft.setCursor(x, y);
    tft.print(s);
}

inline void mostrar(const Texto &t) {
    trocou(0);
    for (int i = 0; i < LINHAS; i++) {
        char s[COLUNAS + 1];
        snprintf(s, sizeof(s), "%-*s", COLUNAS, t[i]);
        escrever(16, 20 + 44 * i, 2, i ? ST77XX_WHITE : ST77XX_CYAN, s);
    }
}

inline void mostrar(const Agora &a) {
    bool tudo = trocou(1);
    for (int c = 0; c < 3; c++) {
        int y = 6 + 70 * c;
        if (tudo) {
            tft.fillRect(0, y, 6, 60, COR[c]);
            escrever(16, y + 4, 2, COR[c], a.nome[c]);
            escrever(290, y + 26, 2, ST77XX_WHITE, "mA");
        }
        char v[10] = "   -- V", ma[8] = "    --";
        if (a.medido[c]) {
            snprintf(v, sizeof(v), "%5.2f V", a.volts[c]);
            snprintf(ma, sizeof(ma), "%6.0f", a.ma[c]);
        }
        escrever(16, y + 34, 2, ST77XX_WHITE, v);
        escrever(138, y + 14, 4, ST77XX_WHITE, ma);
    }
    char s[COLUNAS + 1];
    snprintf(s, sizeof(s), "%-*.*s", COLUNAS, COLUNAS, a.rodape);
    escrever(16, 220, 2, ST77XX_CYAN, s);
}
#else
static U8G2_SSD1306_128X64_NONAME_F_2ND_HW_I2C oled(U8G2_R0, U8X8_PIN_NONE);

inline void iniciar() {
    Wire1.begin(PIN_OLED_SDA, PIN_OLED_SCL, 400000);
    oled.setBusClock(400000);
    oled.begin();
}

inline void mostrar(const Texto &t) {
    oled.clearBuffer();
    oled.setFont(u8g2_font_6x10_tf);
    for (int i = 0; i < LINHAS; i++) oled.drawStr(0, 9 + 13 * i, t[i]);
    oled.sendBuffer();
}

inline void mostrar(const Agora &a) {
    Texto t = {"             V     mA"};
    for (int c = 0; c < 3; c++) {
        if (a.medido[c]) snprintf(t[c + 1], sizeof(t[0]), "%-6s %6.2f %6.0f", a.nome[c], a.volts[c], a.ma[c]);
        else snprintf(t[c + 1], sizeof(t[0]), "%-6s     --     --", a.nome[c]);
    }
    strlcpy(t[4], a.rodape, sizeof(t[4]));
    mostrar(t);
}
#endif

} // namespace tela
