// Medidor de energia do receptor de sondas.
//
// Núcleo 1: leitura do sensor (prioridade alta) e mensagens do receptor.
// Núcleo 0: WiFi, envio ao site e página local. A tela roda no loop(), com a menor
// prioridade, num barramento próprio (I2C no OLED, SPI no TFT).
// A flash só é gravada quando o botão troca o que a placa única mede: uma
// gravação para os dois núcleos por um instante e faria perder leituras.
#include <Arduino.h>
#include <ESPmDNS.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <WebServer.h>
#include <WiFi.h>
#include <Wire.h>
#include <driver/gpio.h>
#include <sys/time.h>

#include "codec.h"
#include "config.h"
#include "dados.h"
#include "fila.h"
#include "pagina.h"
#include "sensor.h"
#include "tela.h"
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

// Estado compartilhado (só leitura fora de quem escreve).
static volatile bool medindo = true;
static volatile bool sensorOk = false;
static volatile bool reiniciarSensor = false; // o botão trocou o canal da placa única
static volatile uint32_t ciclosTotal = 0, ciclosPerdidos = 0, errosI2c = 0;
static volatile uint32_t linhasRuins = 0, eventosRecebidos = 0;
static volatile uint32_t ultimoEnvioMs = 0;
// Cada contador tem um só escritor: leitura, leitura, leitura e envio.
static volatile uint32_t regGuardados = 0, regDescartados = 0, bytesGuardados = 0, regEnviados = 0;
static volatile int ultimoHttp = 0;
static volatile float tensaoV[3], correnteMa[3], cargaMah[3];
static uint32_t bootId;
static sensor::Sensor ina_;

static volatile uint8_t papelEscolhido = 2;
static const char *const NOMES[4] = {"Painel", "Bater.", "Recep.", "Auto"};
#ifdef COMUTADOR
constexpr uint8_t OPCOES = 4; // a quarta é o rodízio automático
#else
constexpr uint8_t OPCOES = 3;
#endif

static float rawParaMa(float raw, int canal) { return raw * 5000.0f / ina_.shunt[canal]; }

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
    static double carga[3]; // soma aqui; as outras tarefas leem a cópia em float
    if (j.n == 0) return;
    Registro r;
    r.tMs = j.inicioMs;
    r.ciclos = min<uint16_t>(j.n, 255);
    r.flags = j.flags | (uint8_t)((~ina_.canais & 7) * FLAG_SEM_CH1);
    for (int c = 0; c < 3; c++) {
        r.ch[c].tensaoMv = j.somaBus[c] / j.n;
        r.ch[c].media = j.soma[c] / j.n;
        r.ch[c].maximo = j.maximo[c] & ~7; // o compactador exige múltiplo de 8
        tensaoV[c] = r.ch[c].tensaoMv / 1000.0f;
        correnteMa[c] = rawParaMa(r.ch[c].media, c);
        carga[c] += correnteMa[c] * (agoraMs - j.inicioMs) / 3600000.0;
        cargaMah[c] = carga[c];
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
    float cicloUs = 0; // medido: o chip varia até 10%
    uint16_t falhas = 0;
    uint8_t pendentes = 0; // flags a marcar na próxima leitura boa
    uint8_t escolhidoAntes = 0xFF;
    uint32_t trocaMs = 0;

    for (;;) {
        // No modo Auto, passa de um canal ao outro a cada RODIZIO_MS.
        bool rodizio = papelEscolhido == 3 && sensorOk && millis() - trocaMs >= RODIZIO_MS;
        if (reiniciarSensor || rodizio) {
            // Fecha o que foi lido com o canal antigo antes de trocar.
            reiniciarSensor = false;
            if (sensorOk) {
                fecharJanela(janela, millis());
                fecharBloco();
                ina_.desligar();
                sensorOk = false;
                for (int c = 0; c < 3; c++) {
                    tensaoV[c] = 0;
                    correnteMa[c] = 0;
                }
            }
            if (papelEscolhido < 3) ina_.papel = papelEscolhido;
            else if (escolhidoAntes == 3) ina_.papel = (ina_.papel + 1) % 3;
            trocaMs = millis();
        }
        escolhidoAntes = papelEscolhido;
        if (!medindo) {
            if (sensorOk) {
                fecharJanela(janela, millis());
                fecharBloco();
                ina_.desligar();
                sensorOk = false;
            }
            vTaskDelay(pdMS_TO_TICKS(200));
            continue;
        }
        if (!sensorOk) {
            if (ina_.iniciar()) {
                sensorOk = true;
                cicloUs = ina_.cicloNominalUs();
                falhas = 0;
                anteriorUs = 0;
            } else {
                ina_.listarBarramento();
                vTaskDelay(pdMS_TO_TICKS(3000));
            }
            continue;
        }

        bool novo = false;
        bool ok = ina_.pronto(novo);
        if (ok && !novo) {
            vTaskDelay(1);
            continue;
        }

        uint32_t agoraUs = micros();
        uint32_t agoraMs = millis();
        int16_t shunt[3];
        uint16_t bus[3];
        for (int c = 0; ok && c < 3; c++) ok = ina_.lerCanal(c, shunt[c], bus[c]);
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
    for (int c = 0; c < 3; c++) cab->shuntUohm[c] = ina_.shunt[c];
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
    if (!corpo) vTaskDelete(nullptr);

    const bool envia = WIFI_SSID[0] && SERVER_URL[0];
    if (WIFI_SSID[0]) {
        WiFi.persistent(false); // não grava na flash
        WiFi.mode(WIFI_STA);
        WiFi.setAutoReconnect(true);
        WiFi.begin(WIFI_SSID, WIFI_PASS);
        configTime(0, 0, "pool.ntp.org", "time.google.com");
    }

    uint32_t proximo = millis() + 10000;
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(200));
        if (!envia) { // só uso local: não acumula
            eventos.confirmar(eventos.tamanho());
            uint32_t n = blocos.tamanho(), nReg = 0;
            for (uint32_t i = 0; i < n; i++) nReg += blocos.ver(i).n;
            blocos.confirmar(n);
            regEnviados = regEnviados + nReg;
            continue;
        }
        if ((int32_t)(millis() - proximo) < 0 || WiFi.status() != WL_CONNECTED) continue;
        bool ok = enviarLote(corpo);
        // Com atraso acumulado, manda o próximo lote em seguida.
        bool atrasado = blocos.tamanho() > LOTE_BLOCOS / 2;
        proximo = millis() + (!ok ? 30000 : atrasado ? 500 : ENVIO_MS);
    }
}

// ── Página local ───────────────────────────────────────────────────────────
static uint32_t filaSegundos() { return (regGuardados - regEnviados) * REGISTRO_MS / 1000; }
static const char *nomeSensor() {
    return !sensorOk ? "sem resposta" : ina_.tipo == sensor::INA228 ? "INA228" : "INA3221";
}

static WebServer servidor(80);

static void responderDados() {
    static const char *const nomes[3] = {"Painel", "Bateria", "Receptor"};
    char s[640];
    int n = snprintf(s, sizeof(s),
                     "{\"sensor\":\"%s\",\"medindo\":%s,\"fila_s\":%lu,\"perdidos\":%lu,\"erros_i2c\":%lu,\"canais\":[",
                     nomeSensor(), medindo ? "true" : "false", (unsigned long)filaSegundos(),
                     (unsigned long)ciclosPerdidos, (unsigned long)errosI2c);
    for (int c = 0; c < 3; c++) {
        bool medido = sensorOk && (ina_.canais & (1 << c));
        n += snprintf(s + n, sizeof(s) - n, "%s{\"nome\":\"%s\",\"medido\":%s,\"V\":%.3f,\"mA\":%.2f,\"mAh\":%.2f}",
                      c ? "," : "", nomes[c], medido ? "true" : "false", tensaoV[c], correnteMa[c], cargaMah[c]);
    }
    snprintf(s + n, sizeof(s) - n, "]}");
    servidor.sendHeader("Cache-Control", "no-store");
    servidor.send(200, "application/json", s);
}

// Tarefa separada do envio, que pode ficar segundos esperando o site.
static void tarefaPagina(void *) {
    while (WiFi.status() != WL_CONNECTED) vTaskDelay(pdMS_TO_TICKS(500));
    MDNS.begin(NOME_NA_REDE);
    servidor.on("/", [] { servidor.send_P(200, "text/html; charset=utf-8", PAGINA_HTML); });
    servidor.on("/dados.json", responderDados);
    servidor.begin();
    for (;;) {
        servidor.handleClient();
        vTaskDelay(pdMS_TO_TICKS(10));
    }
}

// ── Tela e botão ───────────────────────────────────────────────────────────
enum Pagina { AGORA, CARGA, REDE, PLACA };

static void desenhar(int pagina) {
    tela::Texto t = {};
    auto linha = [&t](int i, const char *fmt, auto... args) { snprintf(t[i], sizeof(t[i]), fmt, args...); };
    if (!medindo) {
        linha(0, "Medicao DESLIGADA");
        linha(1, "segure o botao 2 s");
    } else if (!sensorOk) {
        linha(0, "Sensor sem resposta");
        linha(1, "confira SDA %d SCL %d", PIN_INA_SDA, PIN_INA_SCL);
    } else if (pagina == AGORA) {
        tela::Agora a = {};
        for (int c = 0; c < 3; c++) {
            a.nome[c] = NOMES[c];
            a.medido[c] = ina_.canais & (1 << c);
            a.volts[c] = tensaoV[c];
            a.ma[c] = correnteMa[c];
        }
        snprintf(a.rodape, sizeof(a.rodape), "%s fila %lus", WiFi.status() == WL_CONNECTED ? "WiFi ok" : "sem WiFi",
                 (unsigned long)filaSegundos());
        tela::mostrar(a);
        return;
    } else if (pagina == CARGA) {
        linha(0, "mAh desde que ligou");
        for (int c = 0; c < 3; c++) linha(c + 1, "%s %11.1f", NOMES[c], cargaMah[c]);
    } else if (pagina == REDE) {
        if (WiFi.status() == WL_CONNECTED) linha(0, "%s", WiFi.localIP().toString().c_str());
        else linha(0, "WiFi sem rede");
        linha(1, "HTTP %d ha %lus", ultimoHttp,
              ultimoEnvioMs ? (unsigned long)((millis() - ultimoEnvioMs) / 1000) : 0UL);
        linha(2, "Fila %lu s", (unsigned long)filaSegundos());
        linha(3, "Perdidos %lu", (unsigned long)ciclosPerdidos);
        linha(4, "Receptor %lu msgs", (unsigned long)eventosRecebidos);
    } else {
        linha(0, "A placa mede:");
        linha(2, "  %s", NOMES[papelEscolhido]);
        linha(4, "segure 2 s p/ trocar");
    }
    tela::mostrar(t);
}

static void trocarPapel() {
    papelEscolhido = (papelEscolhido + 1) % OPCOES;
    Preferences p;
    p.begin("medidor");
    p.putUChar("papel", papelEscolhido);
    p.end();
    reiniciarSensor = true;
}

void setup() {
    Serial.begin(115200);
    bootId = esp_random();
    Serial.printf("\nMedidor de energia. Sensor: SDA %d, SCL %d. Aviso do receptor: GPIO%d.\n", PIN_INA_SDA, PIN_INA_SCL,
                  PIN_RX_RECEPTOR);
    pinMode(PIN_BOTAO, INPUT_PULLUP);

    Wire.begin(PIN_INA_SDA, PIN_INA_SCL, 400000);
    Wire.setTimeOut(5);
    tela::iniciar();
    Preferences p;
    p.begin("medidor", false);
    papelEscolhido = p.getUChar("papel", 2) % OPCOES;
    p.end();
    ina_.papel = papelEscolhido < 3 ? papelEscolhido : 0;
#ifdef COMUTADOR
    comutador::iniciar();
#endif

    Serial1.setRxBufferSize(1024);
    Serial1.begin(BAUD_RECEPTOR, SERIAL_8N1, PIN_RX_RECEPTOR, -1);
    gpio_pullup_en((gpio_num_t)PIN_RX_RECEPTOR); // linha parada com o receptor desligado

    if (!blocos.iniciar(BUFFER_BLOCOS) || !eventos.iniciar(BUFFER_EVENTOS)) {
        Serial.println("ERRO: sem PSRAM. Confira a placa (N16R8) e o platformio.ini.");
        tela::Texto t = {"ERRO: sem PSRAM"};
        tela::mostrar(t);
        for (;;) delay(1000);
    }

    xTaskCreatePinnedToCore(tarefaLeitura, "leitura", 4096, nullptr, 20, nullptr, 1);
    xTaskCreatePinnedToCore(tarefaReceptor, "receptor", 4096, nullptr, 5, nullptr, 1);
    xTaskCreatePinnedToCore(tarefaEnvio, "envio", 12288, nullptr, 2, nullptr, 0);
    if (WIFI_SSID[0]) xTaskCreatePinnedToCore(tarefaPagina, "pagina", 8192, nullptr, 1, nullptr, 0);
}

// Toque curto troca a página; segurar 2 s liga/desliga a medição, menos na
// página da placa única, onde troca o que ela mede.
void loop() {
    static int pagina = 0;
    static uint32_t apertadoEm = 0, telaEm = 0, serialEm = 0;
    static bool longo = false;
    uint32_t agora = millis();

    if (digitalRead(PIN_BOTAO) == LOW) {
        if (!apertadoEm) apertadoEm = agora;
        else if (!longo && agora - apertadoEm >= 2000) {
            if (pagina == PLACA && medindo && ina_.umaPlaca()) trocarPapel();
            else medindo = !medindo;
            longo = true;
        }
    } else {
        if (apertadoEm && !longo && agora - apertadoEm >= 30) pagina = (pagina + 1) % (ina_.umaPlaca() ? 4 : 3);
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
        Serial.printf("  sensor %s\n", nomeSensor());
        for (int c = 0; c < 3; c++) {
            Serial.printf("  CH%d %.3f V %.2f mA%s\n", c + 1, tensaoV[c], correnteMa[c],
                          sensorOk && !(ina_.canais & (1 << c)) ? " (placa ausente)" : "");
        }
        ciclosAntes = total;
        serialEm = agora;
    }
    delay(20);
}
