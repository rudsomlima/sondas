# Medidor de energia para receptor de radiossondas

*DIY logger (ESP32-S3 + INA3221 or INA228) for the solar panel, battery and
consumption of an [rdzTTGOsonde](https://github.com/dl9rdz/rdz_ttgo_sonde)
receiver. Docs in Portuguese; the diagrams are readable without it.*

Mede sem parar o painel solar, a bateria e o consumo do receptor, e mostra quanto
cada fase dele gasta (acompanhando voo, econômico, cochilando, dormindo…).

![Visão geral](hardware/visao-geral.svg)

> **Estado:** o firmware compila e os cálculos passam nos testes de computador.
> **Nenhum arranjo foi montado e testado ainda.** Confira cada ligação com o
> multímetro, e conte o resultado se montar.

## O que ele faz

- Lê o sensor cerca de 150 vezes por segundo (INA3221) ou 210 (INA228) e guarda
  média e pico a cada 100 ms.
- Sem internet, guarda cerca de 15 a 22 horas na memória e envia depois. Só apaga o
  que o site confirmou. Se faltar energia, o que não foi enviado se perde.
- Conta e marca leituras perdidas, erros e corrente acima do limite, em vez de
  esconder.
- Mostra tudo na tela e em `http://medidor.local`, mesmo sem o site.

## 1. Escolha o sensor

| | INA3221 | Três INA228 | Uma INA228 | Uma INA228 + MOSFETs |
|---|---|---|---|---|
| Mede ao mesmo tempo | os três pontos | os três pontos | um | um por vez, em rodízio |
| Corrente máxima | 1,638 A | 2,73 A | 2,73 A | 2,73 A |
| Menor passo | 0,4 mA | 0,083 mA | 0,083 mA | 0,083 mA |
| Resistor no caminho | 0,1 Ω | 0,015 Ω | 0,015 Ω | 0,015 Ω + MOSFET |
| Montagem | simples | simples | a mais simples | difícil |

**Para começar:** INA3221. **Para medir correntes pequenas, como a do sono
profundo:** INA228. Com dois painéis de 5 W, o INA3221 pode passar do limite com sol
forte; nesses trechos o valor real é maior que o mostrado, e fica marcado.

> **Atenção à versão do INA3221.** Use a que tem as marcas **VPU, GND, GND** nas três
> ilhas grandes. Na antiga os três canais têm o positivo unido, e o painel ficaria
> ligado direto na bateria. O teste está na
> [pinagem](hardware/pinagem-ina3221.svg).

## 2. Junte as peças

| Qtd | Peça | Observação |
|---|---|---|
| 1 | ESP32-S3 DevKitC-1 **N16R8** | precisa dos 8 MB de PSRAM |
| 1 | INA3221, ou 1 a 3 INA228 (Adafruit 5832) | |
| 1 | Tela OLED 0,96" SSD1306 I²C ou TFT 2,0" ST7789V SPI | |
| 1 | Resistor de 1 kΩ | no fio de aviso do receptor |
| 1 | Porta-fusível e fusível de 3 A | no positivo da bateria |
| 1 | Powerbank ou fonte USB | alimenta só o medidor |
| — | Fio de 0,5 mm² ou mais grosso | caminhos de potência |

O circuito foi projetado para o carregador CN3761 e uma célula de lítio. Outro
carregador serve se tiver **terra comum** entre painel e bateria.

## 3. Monte

Abra o desenho do seu arranjo em **[hardware/README.md](hardware/README.md)** e siga
**[docs/MONTAGEM.md](docs/MONTAGEM.md)**. A versão com MOSFETs tem um guia próprio:
[docs/COMUTADOR.md](docs/COMUTADOR.md).

![INA3221 com OLED](hardware/ina3221-oled.svg)

## 4. Grave o firmware

1. Copie `firmware/src/secrets.example.h` para `secrets.h` e preencha o WiFi (rede de
   2,4 GHz). Em `SERVER_URL` ponha o endereço do seu app Sondas; vazio, o medidor
   funciona só na tela e na página local.
2. Abra a pasta `firmware` no [PlatformIO](https://platformio.org) e escolha o ambiente:

   | | OLED | TFT |
   |---|---|---|
   | INA3221 ou INA228 | `esp32s3-n16r8` | `esp32s3-n16r8-tft` |
   | INA228 + MOSFETs | `esp32s3-n16r8-comutado` | `esp32s3-n16r8-comutado-tft` |

3. Grave pela porta USB marcada **UART** e abra o monitor serial em 115200. A cada
   5 s ele mostra o sensor encontrado, as leituras e os contadores. Sem sensor, lista
   os endereços que responderam.

O firmware descobre sozinho qual sensor está ligado. Para trocar de sensor, desligue
o medidor antes.

## 5. Use

| Botão BOOT | Efeito |
|---|---|
| toque curto | próxima página: agora, mAh acumulados, rede, e "A placa mede" (só com uma INA228) |
| segurar 2 s | liga ou desliga a medição |
| segurar 2 s em "A placa mede" | troca entre Painel, Bater., Recep. (e Auto, na versão com MOSFETs) |

Na mesma rede, abra `http://medidor.local` (ou o IP que aparece na página de rede da
tela). A página só mostra; não muda nada. `http://medidor.local/dados.json` traz os
mesmos números para outros programas. Ela não tem senha.

No app Sondas os dados aparecem em **Meu Receptor → Medidor**. Para separar o consumo
por fase, o receptor precisa avisar o que está fazendo:

1. Use o firmware `dev20261224.3` ou mais novo do receptor (versão modificada do
   rdzTTGOsonde; o original não tem essa opção).
2. Rode o teste de recepção (`/rxtest.html` no receptor) e anote.
3. No app, em **Meu Receptor → configuração do firmware → Hardware / pinos**, ponha
   **Medidor de energia** (`energy.tx`) = 4, aplique e reinicie.
4. Repita o teste. Se a recepção piorar, volte para -1.

Sem esse aviso tudo é medido, mas aparece como "Sem aviso do receptor". Guia das
telas do app: [../docs/MEDIDOR_ENERGIA.md](../docs/MEDIDOR_ENERGIA.md).

## Para quem vai mexer no código

| Pasta | Conteúdo |
|---|---|
| `firmware/src/config.h` | pinos, resistores e tempos: comece por aqui |
| `firmware/src/` | `main.cpp` (tarefas), `sensor.h` (escolhe o sensor), `codec.h` (compactação), `tela.h`, `pagina.h` |
| `firmware/teste/` | `python rodar.py`: conversões, compactação, leitura pelo site e desenhos |
| `hardware/` | `python gerar.py` refaz os desenhos lendo os pinos de `config.h` |
| `docs/PROTOCOLO.md` | formato dos dados e dos avisos do receptor |

Se a compilação não achar `xtensa-esp32s3-elf-g++` ou o módulo `esptool`, no Git Bash:

```bash
export PYTHONPATH="$USERPROFILE/.platformio/tools/tool-esptoolpy"
PATH="$HOME/.platformio/tools/toolchain-xtensa-esp-elf/bin:$PATH" \
  ~/.platformio/penv/Scripts/pio.exe run
```

## Conferências pendentes

- [ ] Primeira montagem de cada arranjo e de cada tela.
- [ ] Nenhum campo da configuração do receptor usa o GPIO4, e ele está acessível na placa.
- [ ] O powerbank não desliga sozinho com o medidor ligado.
- [ ] Ciclos perdidos ficam em zero durante os envios e com a página local aberta.
- [ ] A recepção do receptor não piora com `energy.tx` ligado.
- [ ] Tempo de resposta da página do medidor no servidor, com um dia cheio.
- [ ] Correntes conferidas com um multímetro (e o sinal de cada canal).
