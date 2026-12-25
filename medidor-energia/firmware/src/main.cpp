// Medidor de energia do receptor de sondas.
//
// Núcleo 1: leitura do INA3221 (prioridade alta) e mensagens do receptor.
// Núcleo 0: WiFi e envio ao site. A tela roda no loop(), com a menor
// prioridade e num barramento I2C próprio.
// Nada é gravado na flash em funcionamento: uma gravação pararia os dois
// núcleos e faria perder leituras.
#include <Arduino.h>
#include <HTTPClient.h>
#include <U8g2lib.h>
#include <WiFi.h>
#include <Wire.h>
#include <driver/gpio.h>
#include <sys/time.h>

#include "codec.h"
#include "config.h"
#include "dados.h"
#include "fila.h"
#include "ina3221.h"
#if __has_include("secrets.h")
#include "secrets.h"
#else
#warning "src/secrets.h nao existe: compilando sem WiFi"
#include "secrets.example.h"
#undef WIFI_SSID
#define WIFI_SSID ""
#endif

static Fila<Bloco> blocos;
static Fila<Evento> eventos;

static U8G2_SSD1306_128X64_NONAME_F_2ND_HW_I2C tela(U8G2_R0, U8X8_PIN_NONE);

// Estado compartilhado (só leitura fora de quem escreve).
static volatile bool medindo = true;
static volatile bool sensorOk = false;
static volatile uint32_t ciclosTotal = 0, ciclosPerdidos = 0, errosI2c = 0;
static volatile uint32_t linhasRuins = 0, eventosRecebidos = 0;
static volatile uint32_t ultimoEnvioMs = 0;
// Cada contador tem um só escritor: leitura, leitura, leitura e envio.
static volatile uint32_t regGuardados = 0, regDescartados = 0, bytesGuardados = 0, regEnviados = 0;
static volatile int ultimoHttp = 0;
static volatile float tensaoV[3], correnteMa[3];
static volatile double cargaMah[3];
static uint32_t bootId;

static float rawParaMa(float raw, int canal) { return raw * 5000.0f / SHUNT_UOHM[canal]; }

// ── Leitura ────────────────────────────────────────────────────────────────
struct Janela {
    uint32_t inicioMs = 0;
    uint16_t n = 0;
    uint8_t flags = 0;
    int32_t soma[3] = {0, 0, 0};
    uint32_t somaBus[3] = {0, 0, 0};
    int16_t maximo[3] = {INT16_MIN, INT16_MIN, INT16_MIN};
};

static Bloco blocoAtual; // só a tarefa de leitura mexe
static codec::Estado estado;

static void fecharBloco() {
    if (!blocoAtual.n) return;
    if (blocos.inserir(blocoAtual)) {
        regGuardados = regGuardados + blocoAtual.n;
        bytesGuardados = bytesGuardados + blocoAtual.len;
    } else {
        regDescartados = regDescartados + blocoAtual.n;
    }
    blocoAtual.n = 0;
}

static void fecharJanela(Janela &j, uint32_t agoraMs) {
    static uint32_t seq = 0;
    if (j.n == 0) return;
    Registro r;
    r.tMs = j.inicioMs;
    r.ciclos = min<uint16_t>(j.n, 255);
    r.flags = j.flags;
    for (int c = 0; c < 3; c++) {
        r.ch[c].tensaoMv = j.somaBus[c] / j.n;
        r.ch[c].media = j.soma[c] / j.n;
        r.ch[c].maximo = j.maximo[c];
        tensaoV[c] = r.ch[c].tensaoMv / 1000.0f;
        correnteMa[c] = rawParaMa(r.ch[c].media, c);
        cargaMah[c] = cargaMah[c] + correnteMa[c] * (agoraMs - j.inicioMs) / 3600000.0;
    }
    if (!codec::acrescentar(blocoAtual, estado, r, seq)) {
        fecharBloco();
        codec::acrescentar(blocoAtual, estado, r, seq);
    }
    seq++;
    j = Janela();
}

static void tarefaLeitura(void *) {
    Janela janela;
    uint32_t anteriorUs = 0;
    float cicloUs = ina::CICLO_NOMINAL_US; // medido: o chip varia até 10%
    uint16_t falhas = 0;
    uint8_t pendentes = 0; // flags a marcar na próxima leitura boa

    for (;;) {
        if (!medindo) {
            if (sensorOk) {
                fecharJanela(janela, millis());
                fecharBloco();
                ina::escrever(INA_ADDR, ina::REG_CONFIG, ina::CFG_DESLIGADO);
                sensorOk = false;
            }
            vTaskDelay(pdMS_TO_TICKS(200));
            continue;
        }
        if (!sensorOk) {
            if (ina::presente(INA_ADDR) && ina::escrever(INA_ADDR, ina::REG_CONFIG, ina::CFG_MEDINDO)) {
                sensorOk = true;
                falhas = 0;
                anteriorUs = 0;
            } else {
                vTaskDelay(pdMS_TO_TICKS(1000));
            }
            continue;
        }

        uint16_t mask;
        bool ok = ina::ler(INA_ADDR, ina::REG_MASK, mask);
        if (ok && !(mask & 1)) {
            vTaskDelay(1);
            continue;
        }

        uint32_t agoraUs = micros();
        uint32_t agoraMs = millis();
        int16_t shunt[3];
        uint16_t bus[3];
        for (int c = 0; ok && c < 3; c++) ok = ina::lerCanal(INA_ADDR, c, shunt[c], bus[c]);
        if (!ok) {
            errosI2c = errosI2c + 1;
            pendentes |= FLAG_ERRO_I2C;
            if (++falhas >= 100) sensorOk = false; // reconfigura o sensor
            vTaskDelay(1);
            continue;
        }
        falhas = 0;

        if (anteriorUs) {
            uint32_t dt = agoraUs - anteriorUs;
            if (dt > cicloUs * 1.6f) {
                uint32_t perdidos = (uint32_t)(dt / cicloUs + 0.5f) - 1;
                ciclosPerdidos = ciclosPerdidos + perdidos;
                if (perdidos) pendentes |= FLAG_CICLOS_PERDIDOS;
            } else {
                cicloUs += (dt - cicloUs) * 0.01f;
            }
        }
        anteriorUs = agoraUs;
        ciclosTotal = ciclosTotal + 1;

        if (janela.n && agoraMs - janela.inicioMs >= REGISTRO_MS) fecharJanela(janela, agoraMs);
        if (!janela.n) janela.inicioMs = agoraMs;
        janela.n++;
        janela.flags |= pendentes;
        pendentes = 0;
        for (int c = 0; c < 3; c++) {
            janela.soma[c] += shunt[c];
            janela.somaBus[c] += bus[c];
            if (shunt[c] > janela.maximo[c]) janela.maximo[c] = shunt[c];
            if (shunt[c] >= 32752 || shunt[c] <= -32752) janela.flags |= FLAG_SATUROU_CH1 << c;
        }
    }
}

// ── Mensagens do receptor ──────────────────────────────────────────────────
// Formato: $<corpo>*HH\n, HH = XOR em hexadecimal dos caracteres do corpo.
static void guardarEvento(char *linha, uint32_t tMs) {
    static uint32_t seq = 0;
    char *fim = strrchr(linha, '*');
    if (!fim || strlen(fim) < 3) { linhasRuins = linhasRuins + 1; return; }
    uint8_t soma = 0;
    for (char *p = linha; p < fim; p++) soma ^= (uint8_t)*p;
    if (soma != (uint8_t)strtoul(fim + 1, nullptr, 16)) { linhasRuins = linhasRuins + 1; return; }
    *fim = 0;
    Evento e = {};
    e.seq = seq++;
    e.tMs = tMs;
    strlcpy(e.texto, linha, sizeof(e.texto));
    eventosRecebidos = eventosRecebidos + 1;
    if (medindo) eventos.inserir(e);
}

static void tarefaReceptor(void *) {
    char linha[64];
    size_t n = 0;
    bool dentro = false;
    uint32_t tInicio = 0;
    for (;;) {
        while (Serial1.available()) {
            char c = Serial1.read();
            if (c == '$') {
                dentro = true;
                n = 0;
                tInicio = millis();
            } else if (!dentro) {
                continue;
            } else if (c == '\n' || c == '\r') {
                linha[n] = 0;
                dentro = false;
                guardarEvento(linha, tInicio);
            } else if (n < sizeof(linha) - 1) {
                linha[n++] = c;
            } else {
                dentro = false;
                linhasRuins = linhasRuins + 1;
            }
        }
        vTaskDelay(pdMS_TO_TICKS(2));
    }
}

// ── Envio ──────────────────────────────────────────────────────────────────
static uint64_t horaRealMs() {
    struct timeval tv;
    gettimeofday(&tv, nullptr);
    if (tv.tv_sec < 1700000000) return 0; // NTP ainda não chegou
    return (uint64_t)tv.tv_sec * 1000 + tv.tv_usec / 1000;
}

// Liga/desliga vindo do site. Só age quando o valor muda, para não desfazer o
// que foi escolhido no botão.
static void aplicarRespostaDoSite(const String &resposta) {
    static int anterior = -1;
    int agora = resposta.indexOf("\"enabled\":false") >= 0 ? 0
              : resposta.indexOf("\"enabled\":true") >= 0  ? 1 : -1;
    if (agora >= 0 && agora != anterior) medindo = agora;
    if (agora >= 0) anterior = agora;
}

// Envia um lote. Os dados só saem da fila se o site confirmar.
static bool enviarLote(uint8_t *corpo) {
    Cabecalho *cab = (Cabecalho *)corpo;
    Evento *ev = (Evento *)(corpo + sizeof(Cabecalho));
    uint32_t nEv = eventos.espiar(ev, LOTE_EVENTOS);
    // Os blocos vão um atrás do outro, só com os bytes usados.
    uint8_t *p = (uint8_t *)(ev + nEv);
    uint32_t nBl = min<uint32_t>(blocos.tamanho(), LOTE_BLOCOS), nReg = 0;
    for (uint32_t i = 0; i < nBl; i++) {
        const Bloco &b = blocos.ver(i);
        size_t tam = offsetof(Bloco, dados) + b.len;
        memcpy(p, &b, tam);
        p += tam;
        nReg += b.n;
    }

    memcpy(cab->magic, "EMD2", 4);
    cab->bootId = bootId;
    cab->epochMs = horaRealMs();
    cab->agoraMs = millis();
    for (int c = 0; c < 3; c++) cab->shuntUohm[c] = SHUNT_UOHM[c];
    cab->nEventos = nEv;
    cab->nBlocos = nBl;
    cab->ciclosPerdidos = ciclosPerdidos;
    cab->registrosDescartados = regDescartados;
    cab->eventosDescartados = eventos.descartados();
    cab->errosI2c = errosI2c;
    size_t tamanho = p - corpo;

    HTTPClient http;
    if (!http.begin(SERVER_URL)) return false; // https sem verificar certificado
    http.setConnectTimeout(8000);
    http.setTimeout(10000);
    http.addHeader("Content-Type", "application/octet-stream");
    int codigo = http.POST(corpo, tamanho);
    String resposta = codigo == 200 ? http.getString() : String();
    http.end();
    ultimoHttp = codigo;

    // Exige o "ok" no corpo: um portal de login também responde 200.
    if (resposta.indexOf("\"ok\":true") < 0) return false;
    eventos.confirmar(nEv);
    blocos.confirmar(nBl);
    regEnviados = regEnviados + nReg;
    ultimoEnvioMs = millis();
    aplicarRespostaDoSite(resposta);
    return true;
}

static void tarefaEnvio(void *) {
    uint8_t *corpo = (uint8_t *)ps_malloc(sizeof(Cabecalho) + LOTE_EVENTOS * sizeof(Evento) +
                                          LOTE_BLOCOS * sizeof(Bloco));
    if (!corpo || !WIFI_SSID[0]) vTaskDelete(nullptr);

    WiFi.persistent(false); // não grava na flash
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    WiFi.begin(WIFI_SSID, WIFI_PASS);
    configTime(0, 0, "pool.ntp.org", "time.google.com");

    uint32_t proximo = millis() + 10000;
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(200));
        if ((int32_t)(millis() - proximo) < 0 || WiFi.status() != WL_CONNECTED) continue;
        bool ok = enviarLote(corpo);
        // Com atraso acumulado, manda o próximo lote em seguida.
        bool atrasado = blocos.tamanho() > LOTE_BLOCOS / 2;
        proximo = millis() + (!ok ? 30000 : atrasado ? 500 : ENVIO_MS);
    }
}

// ── Tela e botão ───────────────────────────────────────────────────────────
static void desenhar(int pagina) {
    char s[32];
    tela.clearBuffer();
    tela.setFont(u8g2_font_6x10_tf);
    const char *nomes[3] = {"Painel", "Bater.", "Recep."};
    if (!medindo) {
        tela.drawStr(0, 12, "Medicao DESLIGADA");
        tela.drawStr(0, 28, "segure o botao 2 s");
    } else if (!sensorOk) {
        tela.drawStr(0, 12, "INA3221 sem resposta");
        tela.drawStr(0, 28, "confira SDA 8 / SCL 9");
    } else if (pagina == 0) {
        tela.drawStr(0, 9, "Agora        V     mA");
        for (int c = 0; c < 3; c++) {
            snprintf(s, sizeof(s), "%s %6.2f %6.0f", nomes[c], tensaoV[c], correnteMa[c]);
            tela.drawStr(0, 26 + 13 * c, s);
        }
    } else if (pagina == 1) {
        tela.drawStr(0, 9, "mAh desde que ligou");
        for (int c = 0; c < 3; c++) {
            snprintf(s, sizeof(s), "%s %11.1f", nomes[c], (double)cargaMah[c]);
            tela.drawStr(0, 26 + 13 * c, s);
        }
    } else {
        snprintf(s, sizeof(s), "WiFi %s", WiFi.status() == WL_CONNECTED ? "ok" : "sem rede");
        tela.drawStr(0, 9, s);
        snprintf(s, sizeof(s), "HTTP %d ha %lus", ultimoHttp,
                 ultimoEnvioMs ? (unsigned long)((millis() - ultimoEnvioMs) / 1000) : 0UL);
        tela.drawStr(0, 22, s);
        snprintf(s, sizeof(s), "Fila %lu s", (unsigned long)((regGuardados - regEnviados) * REGISTRO_MS / 1000));
        tela.drawStr(0, 35, s);
        snprintf(s, sizeof(s), "Perdidos %lu", (unsigned long)ciclosPerdidos);
        tela.drawStr(0, 48, s);
        snprintf(s, sizeof(s), "Receptor %lu msgs", (unsigned long)eventosRecebidos);
        tela.drawStr(0, 61, s);
    }
    tela.sendBuffer();
}

void setup() {
    Serial.begin(115200);
    bootId = esp_random();
    pinMode(PIN_BOTAO, INPUT_PULLUP);

    Wire.begin(PIN_INA_SDA, PIN_INA_SCL, 400000);
    Wire.setTimeOut(5);
    Wire1.begin(PIN_OLED_SDA, PIN_OLED_SCL, 400000);
    tela.setBusClock(400000);
    tela.begin();

    Serial1.setRxBufferSize(1024);
    Serial1.begin(BAUD_RECEPTOR, SERIAL_8N1, PIN_RX_RECEPTOR, -1);
    gpio_pullup_en((gpio_num_t)PIN_RX_RECEPTOR); // linha parada com o receptor desligado

    if (!blocos.iniciar(BUFFER_BLOCOS) || !eventos.iniciar(BUFFER_EVENTOS)) {
        Serial.println("ERRO: sem PSRAM. Confira a placa (N16R8) e o platformio.ini.");
        tela.setFont(u8g2_font_6x10_tf);
        tela.drawStr(0, 12, "ERRO: sem PSRAM");
        tela.sendBuffer();
        for (;;) delay(1000);
    }

    xTaskCreatePinnedToCore(tarefaLeitura, "leitura", 4096, nullptr, 20, nullptr, 1);
    xTaskCreatePinnedToCore(tarefaReceptor, "receptor", 4096, nullptr, 5, nullptr, 1);
    xTaskCreatePinnedToCore(tarefaEnvio, "envio", 12288, nullptr, 2, nullptr, 0);
}

// Toque curto troca a página; segurar 2 s liga/desliga a medição.
void loop() {
    static int pagina = 0;
    static uint32_t apertadoEm = 0, telaEm = 0, serialEm = 0;
    static bool longo = false;
    uint32_t agora = millis();

    if (digitalRead(PIN_BOTAO) == LOW) {
        if (!apertadoEm) apertadoEm = agora;
        else if (!longo && agora - apertadoEm >= 2000) {
            medindo = !medindo;
            longo = true;
        }
    } else {
        if (apertadoEm && !longo && agora - apertadoEm >= 30) pagina = (pagina + 1) % 3;
        apertadoEm = 0;
        longo = false;
    }

    if (agora - telaEm >= 500) {
        telaEm = agora;
        desenhar(pagina);
    }

    if (agora - serialEm >= 5000) {
        static uint32_t ciclosAntes = 0;
        uint32_t total = ciclosTotal;
        Serial.printf("ciclos/s %lu | perdidos %lu | i2c %lu | fila %lu reg (descartados %lu) | %.1f B/reg | msgs %lu (ruins %lu) | http %d\n",
                      (unsigned long)((total - ciclosAntes) * 1000UL / (agora - serialEm)), (unsigned long)ciclosPerdidos,
                      (unsigned long)errosI2c, (unsigned long)(regGuardados - regEnviados), (unsigned long)regDescartados,
                      regGuardados ? (double)bytesGuardados / regGuardados : 0.0,
                      (unsigned long)eventosRecebidos, (unsigned long)linhasRuins, ultimoHttp);
        for (int c = 0; c < 3; c++) Serial.printf("  CH%d %.3f V %.1f mA\n", c + 1, tensaoV[c], correnteMa[c]);
        ciclosAntes = total;
        serialEm = agora;
    }
    delay(20);
}
