// Copie para secrets.h e preencha. secrets.h não entra no repositório.
#pragma once

// Rede de 2,4 GHz (a ESP32 não usa 5 GHz).
#define WIFI_SSID "nome-da-rede"
#define WIFI_PASS "senha-da-rede"

// Endereço do app Sondas que vai receber as leituras, terminando em
// /api/energy-meter. Exemplo: "https://meu-site.com/api/energy-meter".
// Vazio = não envia nada; use só a tela e http://medidor.local
#define SERVER_URL ""
