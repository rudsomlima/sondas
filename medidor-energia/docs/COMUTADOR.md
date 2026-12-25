# Uma INA228 comutada por MOSFETs

O medidor passa a mesma placa do painel para a bateria e para o receptor, sem mexer
nos fios. As peças podem sair de uma placa-mãe velha. **É a montagem mais difícil e
não foi testada**: monte primeiro o arranjo de uma INA228 e veja as leituras
funcionando.

- Ligações gerais: [com OLED](../hardware/ina228-comutado-oled.svg) ou
  [com TFT](../hardware/ina228-comutado-tft.svg)
- Circuito de cada chave:

![Circuito de uma chave](../hardware/comutador.svg)

## Como funciona

O resistor de medição fica nos **negativos**. Cada negativo passa por uma chave com
dois MOSFETs:

- **QD**, o caminho direto, fica ligado sozinho pelo resistor de 100 kΩ. Sem energia no
  medidor, tudo segue direto e o receptor continua funcionando.
- **QS** leva a corrente pelo resistor da INA228, só no canal que está sendo medido.

A troca liga o caminho novo antes de abrir o antigo, sem cortar a alimentação. Um
MOSFET por posição basta porque a queda é de poucos milivolts, e o diodo interno não
chega a conduzir.

Por que não um CI multiplexador (CD4052 e parecidos)? Alimentado com 3,3 V, ele não
passa sinais no nível da bateria, e ainda exigiria três resistores de medição.

## Peças

| Qtd | Peça | De onde |
|---|---|---|
| 6 | MOSFET canal **N**, 20 V ou mais, que ligue bem com 3 V | reguladores da placa-mãe |
| 3 | 2N7002 ou outro canal N pequeno | placa-mãe |
| 10 | Resistor de 100 kΩ | 9 nas chaves, 1 no divisor |
| 1 | Resistor de 47 kΩ | divisor da tensão do painel |
| 1 | Resistor de 1 kΩ | **obrigatório** no fio de aviso do receptor |

## Escolha e teste os MOSFETs

![Pinagem dos MOSFETs](../hardware/pinagem-mosfets.svg)

Placas-mãe têm também canal P e peças parecidas. Procure a ficha do código impresso e
confirme: canal N, tensão de limiar Vgs(th) máxima de 2,5 V (de preferência abaixo de
2 V) e resistência informada para 4,5 V ou menos.

## Cuidados

- **Não ligue o GND do receptor ao medidor.** A referência chega pelo próprio negativo,
  através do MOSFET. Um segundo caminho desviaria a corrente. Isso inclui o USB do
  receptor ligado a um computador e malha de antena aterrada junto do medidor.
- Os negativos dos painéis e da bateria também só podem chegar ao GND pela chave.
- Na INA228, VBUS vai ao **nó BAT+** e o jumper VBUS do verso fica aberto. A tensão do
  painel vem do divisor, no GPIO1.
- Com a bateria muito baixa, o QD também recebe menos tensão. Um MOSFET de limiar alto
  pode desligar o receptor antes da hora.
- Antes de ligar o receptor: medidor desligado, bateria conectada, e cada negativo com
  continuidade para o GND.

## Uso

Grave `esp32s3-n16r8-comutado` ou `esp32s3-n16r8-comutado-tft`. Na tela **A placa
mede**, segure 2 s para alternar entre Painel, Bater., Recep. e **Auto**.

No Auto, ele troca a cada 10 s (`RODIZIO_MS` em `config.h`). Cada medida cobre um terço
do tempo, então os totais em mAh valem só pelo tempo medido, e um pico curto pode cair
fora da vez.
