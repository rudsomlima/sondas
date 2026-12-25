# Esquemas e pinagens

Escolha a linha do seu sensor e a coluna da sua tela. Passo a passo:
[docs/MONTAGEM.md](../docs/MONTAGEM.md).

| Sensor | Tela OLED | Display TFT |
|---|---|---|
| INA3221 | [desenho](ina3221-oled.svg) | [desenho](ina3221-tft.svg) |
| Três INA228 | [desenho](ina228x3-oled.svg) | [desenho](ina228x3-tft.svg) |
| Uma INA228 no painel | [desenho](ina228-painel-oled.svg) | [desenho](ina228-painel-tft.svg) |
| Uma INA228 na bateria | [desenho](ina228-bateria-oled.svg) | [desenho](ina228-bateria-tft.svg) |
| Uma INA228 no receptor | [desenho](ina228-receptor-oled.svg) | [desenho](ina228-receptor-tft.svg) |
| [Uma INA228 com MOSFETs](../docs/COMUTADOR.md) | [desenho](ina228-comutado-oled.svg) | [desenho](ina228-comutado-tft.svg) |

Etiquetas coloridas com o mesmo nome (3V3, GND…) são ligadas entre si. Fios que se
cruzam sem uma bolinha não se tocam.

## Pinagens

As placas estão desenhadas com os pinos na posição real. Telas e MOSFETs variam entre
fabricantes: vale o nome impresso ou a ficha da peça.

### INA3221

![Pinagem do INA3221](pinagem-ina3221.svg)

### INA228

![Pinagem da INA228](pinagem-ina228.svg)

### ESP32-S3

![Pinagem da ESP32-S3](pinagem-esp32s3.svg)

### Telas

![Pinagem das telas](pinagem-telas.svg)

### MOSFETs

![Pinagem dos MOSFETs](pinagem-mosfets.svg)

## Mudar um desenho

Os `.svg` são gerados. Mude `gerar.py` (ligações) ou `modulos.py` (placas) e rode
`python gerar.py`; não precisa instalar nada. Os pinos vêm de
`../firmware/src/config.h`, então, se mudar lá, rode de novo.

## Fontes

- [Texas Instruments: INA3221](https://www.ti.com/lit/gpn/ina3221) e
  [INA228](https://www.ti.com/lit/gpn/ina228)
- [done.land: as duas versões do módulo INA3221](https://done.land/components/power/measuringcurrent/viashunt/ina3221/)
- [Adafruit INA228 (5832)](https://learn.adafruit.com/adafruit-ina228-i2c-power-monitor)
