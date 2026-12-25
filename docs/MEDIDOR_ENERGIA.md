# Medidor de energia

Um aparelho separado (ESP32-S3 com um INA3221 ou com uma a três INA228) mede o
painel solar, a bateria e o consumo do receptor, e envia as leituras ao app.

![Visão geral](../medidor-energia/hardware/visao-geral.svg)

- Peças, firmware e uso do medidor: [../medidor-energia/README.md](../medidor-energia/README.md)
- Esquemas e pinagens: [../medidor-energia/hardware/README.md](../medidor-energia/hardware/README.md)
- Passo a passo da montagem: [../medidor-energia/docs/MONTAGEM.md](../medidor-energia/docs/MONTAGEM.md)
- Formato dos dados e avisos do receptor: [../medidor-energia/docs/PROTOCOLO.md](../medidor-energia/docs/PROTOCOLO.md)

## A aba Medidor (em "Meu receptor")

| Item | O que faz |
|---|---|
| **Medir** | Liga ou desliga a coleta. O medidor obedece no envio seguinte |
| **Receptor acompanhado** | De qual receptor são os avisos de fase e o consumo |
| **Usar o consumo medido na "Calibrar consumo"** | Os valores medidos substituem os digitados |
| **Linha de estado** | Último envio, leituras perdidas, registros descartados e erros do sensor. Fica amarela após 5 min sem envio |
| **Dia** | Escolhe o dia (horário de Brasília). "Baixar planilha" gera um CSV por minuto |
| **Totais** | mAh gerados pelo painel, saldo da bateria e consumo do receptor, com o tempo medido de cada um. Canal não medido (placa ausente) não conta como zero |
| **Gráficos** | Corrente e tensão, um ponto por minuto. Na bateria, corrente positiva é carga |
| **Tabela por fase** | Tempo, média, máxima, consumo e parte de cada fase. Tocar numa linha destaca o gráfico |
| **Consumo por nível** | Média dos últimos 7 dias; um nível só aparece com 5 min medidos |

A tela se atualiza a cada minuto. A análise de um dia pode ter até 5 min de
atraso, para não pesar na VM.

## Fases do receptor

O receptor avisa o que está fazendo por um fio até o medidor (opção
`energy.tx`, firmware `dev20261224.3` ou mais novo). Sem o fio, as medições
aparecem como "Sem aviso do receptor".

| Fase | Alimenta na calibração |
|---|---|
| Pleno, Acompanhando voo | Pleno |
| Econômico | Econômico |
| Silencioso, Pulsado escutando | Silencioso |
| Pulsado cochilando | Cochilo |
| Sono profundo | Sono profundo |
| WiFi religado, Enviando ao app, Ligando | nenhum (são picos) |

Para ligar: em **Meu receptor → configuração do firmware → Hardware / pinos**,
ponha **Medidor de energia** = 4 (TTGO LoRa32 V2.1), aplique e reinicie. O
padrão `-1` deixa desligado.

A calibração com o valor medido só vale quando o receptor acompanhado é o
mesmo que está aberto na tela.

## Servidor

| Rota | Uso |
|---|---|
| `POST /api/energy-meter` | envio binário do medidor; a resposta diz se deve continuar medindo |
| `GET /api/energy-meter?dia=AAAA-MM-DD` | análise do dia, ajustes, estado e calibração |
| `GET`/`POST /api/energy-meter/config` | ajustes (`enabled`, `receiver`, `useMeasured`) |

Código: `app/lib/energia/` (`protocolo.ts` decodifica, `analise.ts` separa por
fase, `store.ts` grava) e `app/meu-receptor/components/EnergyMeterPanel.tsx`.

Dados em `DATA_DIR/energia` (em desenvolvimento, `.data/energia`):

- leituras completas por 7 dias, depois só o resumo por minuto, por 400 dias;
- teto de 300 MB, apagando o mais antigo;
- entram no backup diário (`deploy/oracle/backup.sh`), que guarda várias
  cópias.

## Sem senha

As rotas não pedem senha. Quem souber o endereço pode enviar leituras falsas
(que mudariam a calibração) ou desligar a medição. Há limite de tamanho por
envio, de 240 envios por minuto e o teto de disco.

## O que falta conferir

O medidor ainda não foi testado na placa, nem a recepção do receptor com
`energy.tx` ligado. A lista está no
[README do medidor](../medidor-energia/README.md#conferências-pendentes).
