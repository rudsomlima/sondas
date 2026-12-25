# Montagem passo a passo

Vale para o INA3221 e para uma ou três INA228. Com MOSFETs, siga também
[COMUTADOR.md](COMUTADOR.md), que muda a parte de potência.

> **Perigo:** uma célula de lítio em curto pode pegar fogo. Monte sem bateria e sem
> painel, use o fusível e isole toda emenda.

## Antes de soldar

1. **INA3221:** faça o teste de continuidade da [pinagem](../hardware/pinagem-ina3221.svg).
   IN1+, IN2+ e IN3+ não podem estar unidos. Se estiverem, não use a placa.
2. **Carregador:** confirme continuidade entre o negativo da entrada (IN−) e o da
   bateria (BAT−). Se não houver, **pare**: o circuito depende de terra comum.
3. **Tela:** leia os nomes impressos. A ordem de VCC e GND varia entre fabricantes.

## Sinais

| ESP32-S3 | INA3221 | INA228 | OLED | TFT |
|---|---|---|---|---|
| 3V3 | VS e VPU | VIN | VCC | VCC |
| GND | GND | GND | GND | GND |
| GPIO9 | SCL | SCL | | |
| GPIO8 | SDA | SDA | | |
| GPIO5 / GPIO4 | | | SCL / SDA | |
| GPIO12 / GPIO11 | | | | SCL / SDA |
| GPIO14, 13, 10, 21 | | | | RES, DC, CS, BLK |
| GPIO16 | | | | |

O **GPIO16** vai, por um resistor de **1 kΩ**, ao GPIO4 do receptor. O resistor limita
a corrente que entra no medidor quando ele está desligado e o receptor não.

- Fios de sinal com até 20 cm.
- INA3221: PV, CRI, WAR e TC ficam soltos.
- INA228: dá para usar cabo STEMMA QT / Qwiic (preto GND, vermelho 3V3, azul SDA,
  amarelo SCL). ALRT fica solto.
- O GND da ESP32 precisa chegar ao terra comum. No INA3221, use uma das ilhas grandes
  GND para isso.

## Potência

O sensor entra em série no **positivo**. A bateria deixa de ir direto ao receptor.
"Nó BAT+" é a saída BAT+ do carregador.

| Medida | Entra em | Sai de | Vai para |
|---|---|---|---|
| Painel (canal 1) | IN1+ / VIN+ ← painéis + | IN1− / VIN− | carregador IN+ |
| Bateria (canal 2) | IN2+ / VIN+ ← nó BAT+ | IN2− / VIN− | fusível → bateria + |
| Receptor (canal 3) | IN3+ / VIN+ ← nó BAT+ | IN3− / VIN− | receptor + |

Todos os negativos vão ao GND do carregador. Bateria positiva na tela = carregando.

**INA228:** em cada placa ponha um fio curto entre os parafusos **VBUS** e **VIN−** e
deixe o jumper VBUS do verso aberto. Sem esse fio a tensão aparece como zero.

**Três INA228:** feche A0 na placa da bateria e A1 na do receptor (endereços na
[pinagem](../hardware/pinagem-ina228.svg)).

**Uma INA228:** ligue direto os dois caminhos que não vai medir. Na tela **A placa
mede**, segure o botão 2 s até aparecer o mesmo item. Para mudar a placa de lugar,
desligue painel e bateria antes.

## Primeira ligação

1. Com tudo desconectado, meça: nó BAT+ e GND **não** podem ter continuidade.
2. Ligue só o USB do medidor. A tela deve mostrar o sensor funcionando, com valores
   perto de zero.
3. Coloque o fusível. Confira a tensão da bateria na tela e com o multímetro.
4. Ligue o receptor e, por último, o painel.
5. Compare uma corrente com o multímetro em série.

Para desligar, faça o caminho contrário: painel, receptor, fusível.

## Limites do INA3221 com o resistor de fábrica

- Acima de **1,638 A** o registro é marcado como saturado e o valor real é maior.
- Com 0,5 A, o receptor recebe 0,1 V a menos quando está na bateria (dois resistores no
  caminho). Com a bateria quase vazia, ele pode desligar um pouco antes.
- Com 1,6 A de carga, a bateria fica 0,16 V abaixo da saída do carregador e pode não
  encher por completo.

Para medir até 3,276 A, solde outro R100 por cima do original e mude o canal para
`50000` em `SHUNT_UOHM` (`firmware/src/config.h`). As trilhas dessas placas são finas:
evite passar de 2 A contínuos.

## Se algo não funcionar

| O que aparece | Verifique |
|---|---|
| "Sensor sem resposta" | 3V3, GND, SDA e SCL. O monitor serial lista os endereços que responderam: o sensor é 0x40 (ou 0x41 / 0x44 nas INA228) |
| Nenhum endereço responde | SDA e SCL trocados, ou sensor sem alimentação |
| "ERRO: sem PSRAM" | a placa não é N16R8 |
| Tela OLED apagada | VCC e GND na ordem certa; SDA no GPIO4 e SCL no GPIO5 |
| TFT aceso, mas branco ou com lixo | gravou o ambiente `-tft`? Confira RES, DC e CS |
| TFT com cores invertidas | acrescente `tft.invertDisplay(false);` ao fim de `iniciar()` em `firmware/src/tela.h` |
| Tensão zero na INA228 | falta o fio entre VBUS e VIN− |
| Corrente com sinal trocado | IN+ e IN− daquele canal invertidos |
| "HTTP -1" ou fila crescendo | `SERVER_URL`, WiFi e se o site está no ar |
| Medidor desliga sozinho | o powerbank corta com consumo baixo; use outro ou uma fonte |
| `medidor.local` não abre | use o IP da página de rede da tela |
