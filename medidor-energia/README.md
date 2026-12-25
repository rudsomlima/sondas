# Medidor de energia do receptor

Aparelho separado que mede o painel solar, a bateria e o consumo do receptor
rdzTTGOsonde, e envia os dados ao site Sondas.

**Estado:** montagem definida e firmware do medidor compilando, ainda não testado
na placa. O aviso de fases está no receptor (firmware `dev20261224.3`, desligado
por padrão) e a aba **Medidor** está publicada no app: ver
[../docs/MEDIDOR_ENERGIA.md](../docs/MEDIDOR_ENERGIA.md).

![Esquema elétrico](hardware/esquema.svg)

## Peças

| Qtd | Peça | Observação |
|---|---|---|
| 1 | ESP32-S3 DevKitC-1 N16R8 | medidor |
| 1 | Módulo INA3221 (3 canais) | vem com resistores R100 (0,1 Ω) |
| 1 | Tela OLED 0,96" SSD1306 I2C | 128 × 64 |
| 1 | Resistor de 1 kΩ, 1/4 W | recomendado, no fio de sinal do receptor |
| 1 | Porta-fusível e fusível de 3 A | no positivo da bateria |
| — | Fio de 0,5 mm² (ou mais grosso) | caminhos de potência |
| — | Jumpers curtos e cabo USB | sinais e alimentação |

## Ligações

### Potência

| De | Para |
|---|---|
| Painéis + | INA3221 IN1+ |
| INA3221 IN1− | CN3761 IN+ |
| CN3761 BAT+ | INA3221 IN2+ **e** IN3+ |
| INA3221 IN2− | fusível → bateria + |
| INA3221 IN3− | positivo do conector de bateria do receptor |
| Painéis −, bateria −, receptor −, GND do INA3221 | GND do CN3761 |

A bateria **não** fica mais ligada direto no receptor: tudo passa pelo INA3221.

### Sinais

| ESP32-S3 | Vai para |
|---|---|
| 3V3 | VS do INA3221 e VCC da tela |
| GND | GND do INA3221, da tela e do receptor |
| GPIO8 | SDA do INA3221 |
| GPIO9 | SCL do INA3221 |
| GPIO4 | SDA da tela |
| GPIO5 | SCL da tela |
| GPIO16 | resistor de 1 kΩ → GPIO4 do receptor |
| USB | powerbank |

Se o módulo INA3221 tiver o pino **VPU**, ligue também no 3V3. Os pinos PV,
CRI, WAR e TC ficam soltos. Confira os nomes impressos na sua placa.

## Limites com os resistores originais (0,1 Ω)

- Cada canal mede até **1,638 A**, em passos de 0,4 mA. Acima disso o registro é
  marcado como saturado e o valor real é maior que o mostrado. Pode acontecer no
  painel (CH1) e na carga da bateria (CH2) com sol forte.
- A bateria passa por CH2 e CH3: com 0,5 A, o receptor recebe 0,1 V a menos.
- Com 1,6 A de carga, a bateria fica 0,16 V abaixo da saída do carregador e pode
  não encher por completo.

Se um resistor mudar, ajuste `SHUNT_UOHM` em `firmware/src/config.h`.

O resistor de 1 kΩ limita a corrente que o receptor injeta no medidor quando o
powerbank está desligado.

## Montagem, na ordem

A célula não tem proteção (sem BMS). Um curto nela pode causar fogo.

1. Desligue o painel e tire a bateria.
2. Com o multímetro, confirme continuidade entre IN− e BAT− do CN3761. Se não
   houver, **pare**: o esquema depende de terra comum.
3. Faça os sinais (seção B) e depois a potência (seção A), com o fusível fora.
4. Confira cada linha das tabelas. Verifique que não há curto entre o nó comum
   e o GND.
5. Ligue primeiro a bateria (coloque o fusível), depois o painel. Para
   desligar, faça o contrário.

## Firmware

1. Copie `firmware/src/secrets.example.h` para `secrets.h` e preencha o WiFi.
2. Abra a pasta `firmware` no PlatformIO, compile e grave pela porta USB marcada
   **UART**.
3. No monitor serial (115200), a cada 5 s aparecem as leituras, os ciclos por
   segundo (cerca de 150) e os ciclos perdidos.

Botão BOOT: toque curto troca a página da tela; segurar 2 s liga ou desliga a
medição. Formato dos dados: [docs/PROTOCOLO.md](docs/PROTOCOLO.md).

Os registros são compactados sem perdas: 9 a 13 bytes cada (em dados
simulados), em vez de 28. Sem internet, a memória guarda cerca de 15 a 22 h; o
monitor serial mostra os bytes por registro reais.

Teste do compactador no computador (o `-mno-ms-bitfields` só é preciso no
MinGW):

```bash
g++ -std=c++11 -O2 -mno-ms-bitfields firmware/teste/codec_teste.cpp -o t
./t blocos.bin esperado.csv
```

Se a compilação disser que não achou `xtensa-esp32s3-elf-g++` ou o módulo
`esptool`, no Git Bash:

```bash
export PYTHONPATH="$USERPROFILE/.platformio/tools/tool-esptoolpy"
PATH="$HOME/.platformio/tools/toolchain-xtensa-esp-elf/bin:$PATH" \
  ~/.platformio/penv/Scripts/pio.exe run
```

## Ligar no receptor e no site

1. Com o firmware `dev20261224.3` ou mais novo no receptor, abra no app
   **Meu Receptor → configuração do firmware → Hardware / pinos** e ponha
   **Medidor de energia** (`energy.tx`) = 4; o padrão `-1` deixa desligado.
   Aplique e reinicie. A página do próprio receptor só mostra o campo depois
   de atualizar o sistema de arquivos, o que a atualização automática não faz.
2. Antes e depois, rode o teste de recepção (`/rxtest.html`) e compare.
3. Em **Meu Receptor →
   Medidor**, escolha o receptor acompanhado e, se quiser, marque o uso do
   consumo medido na "Calibrar consumo".

## Conferências pendentes

- [ ] Nenhum campo da configuração do receptor usa o GPIO4.
- [ ] O GPIO4 está acessível nos pinos da sua placa.
- [ ] O powerbank não desliga sozinho com o medidor ligado.
- [ ] Ciclos perdidos ficam em zero durante os envios.
- [ ] A recepção do receptor não piora com `energy.tx` ligado.
- [ ] Tempo de resposta da página do medidor na VM, com um dia cheio.
- [ ] Correntes conferidas com um multímetro (e o sinal de cada canal).
