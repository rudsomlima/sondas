# Avisos do Telegram

Configuração e modelos ficam na página `/telegram`. As configurações são
persistidas em `sondas/telegram-settings.json` no R2; o token do bot não é
enviado de volta ao navegador.

## Configurar o destino

1. Crie um bot pelo BotFather e informe o token em `/telegram`.
2. Para mensagens privadas, abra o bot e envie `/start`. Para um grupo, adicione
   o bot ao grupo e envie uma mensagem nele.
3. Use **Detectar** para localizar a conversa mais recente que enviou uma
   atualização ao bot. Confira o nome e o ID preenchidos e salve.
4. Ative os avisos desejados e salve as configurações.

O destino pode ser uma conversa privada ou um grupo. A detecção usa
`getUpdates` do Telegram (`POST /api/telegram-detect-chat`); se não encontrar
uma conversa, envie uma nova mensagem no chat/grupo e tente outra vez.

## Alertas do sistema (conversa privada)

O campo **Conversa privada para alertas do sistema** (`adminChatId`) é separado
do grupo. Abra o bot em conversa privada, envie `/start` e use **Detectar**
(só aceita chat privado). Avisos como "o poll parou" ou "voltou" saem só para
essa conversa, nunca para o grupo, e vêm do `deploy/oracle/watchdog.sh` da VM
(ver `docs/ORACLE.md`). Campo vazio = alertas do sistema desligados.

## Editar os modelos

São seis modelos editáveis, com os padrões definidos em
`app/lib/telegramMessage.ts`:

| Modelo | Chave |
| --- | --- |
| Lançamento | `launch` |
| Pouso | `landing` |
| Receptor offline | `receiverOffline` |
| Receptor voltou online | `receiverOnline` |
| Bateria baixa | `lowBattery` |
| Bateria normalizada | `batteryOk` |

Na tela, adicione blocos clicando ou arrastando badges, reorganize-os e confira
a prévia preenchida com valores de exemplo. **Salvar modelos** grava as
alterações; **Restaurar todos ao padrão** remove as substituições salvas. Cada
modelo tem seu próprio botão de teste. O teste de lançamento e de pouso envia
uma imagem do mapa quando os tiles estão disponíveis; os testes de receptor e
bateria enviam texto. Os testes de lançamento e pouso usam pontos aleatórios
no Rio Grande do Norte.

A chave geral **Notificações ativas** fica na configuração do bot. A ativação
individual fica dentro de cada cartão de modelo; assim, cada uma das seis
mensagens pode ser pausada separadamente. As opções de escopo do pouso ficam no
modelo **Pouso**; os limites de tempo offline e tensão ficam, respectivamente,
nos modelos **Receptor offline** e **Bateria baixa**. Offline/online compartilham
a detecção do estado do receptor, assim como bateria baixa/normalizada, mas cada
modelo controla separadamente se a mensagem daquela transição é enviada.

Os blocos representam tokens como `{header}`, `{stationLine}`,
`{landingCityLine}`, `{altitudeLine}`, `{linksLine}`, `{offlineHeader}` e
`{lowBatteryBody}`. A lista completa e seus nomes visuais ficam em
`EVENT_TEMPLATE_TOKENS` e `ALERT_TEMPLATE_TOKENS` em `app/telegram/page.tsx`.
É possível incluir HTML aceito pelo Telegram, como `<b>texto</b>`. Os valores
dinâmicos são escapados antes da substituição.
Modelos de pouso antigos sem `{landingCityLine}` exibem a localidade no fim
da legenda da foto quando a busca reversa consegue identificá-la.

## Fonte e último quadro

- **Fonte: receptor (PU7IOL)** = o quadro veio direto do seu receptor; entre
  parênteses, o código com que ele envia ao SondeHub (`sondehub.callsign`). Com
  outra fonte, o código de quem ouviu por último sai em "Último receptor".
- Com a fonte **radiosondy.info**, o receptor vem da página do voo (a lista do
  mapa deles não informa quem ouviu). Se a página não responder em 6 s, o aviso
  sai sem essa linha.
- Os links saem um por linha: Google Maps e SondeHub.
- O aviso de **pouso usa sempre o último quadro, o de menor altura**, venha ele
  do receptor ou do SondeHub. O receptor (firmware `dev20261211.10` ou mais
  novo) manda o quadro mais recente a cada minuto em voo, a cada 10 s abaixo de
  4 km na descida e quando a sonda se cala. Os dois são comparados em
  `app/lib/heardFrames.ts`: vence o mais recente e, se forem do mesmo minuto, o
  mais baixo (o horário do SondeHub é o do GPS, 18 s à frente do UTC).
- Se o último quadro mostra a sonda ainda no ar, o aviso espera.

## Pouso estimado

Muitas vezes nenhum receptor ouve a sonda até o chão: à noite o último sinal
de Natal costuma vir a 2-3 km de altura. Nesse caso o app calcula o pouso a
partir do último sinal (altura, velocidade de descida e vento) e avisa quando
esse horário passa. A mensagem diz **"pousou (estimado)"**, o horário é o do
toque no chão calculado e o bloco `{landingEstimateLine}` (etiqueta "Pouso
estimado") explica de onde veio a conta:

> 🧮 Sinal perdido a 2172 m às 22:33:33; chão ~15 min depois, posição
> projetada pelo vento

No mapa da foto o pino cinza é onde o sinal sumiu; o vermelho, o pouso
projetado. Modelos salvos sem `{landingEstimateLine}` recebem essa linha no
fim, para um pouso calculado nunca parecer confirmado. Quando o último sinal
já veio perto do chão (abaixo de 500 m) o aviso sai sem a marcação de
estimativa, logo no ciclo seguinte do cron (2 min), sem esperar 10 min sem
sinal.

Se o envio ao Telegram falhar, o aviso não fica marcado como enviado: o
próximo ciclo tenta de novo.

## Imagem de pouso

O mapa estático é montado em `app/lib/staticMap.ts` com tiles do OpenStreetMap.
Para pouso em terra, a busca reversa tenta obter o município e a UF e monta
`município-UF` (por exemplo, `Natal-RN`). No mar, usa o nome da área marítima
quando disponível. A consulta ao Nominatim é de melhor esforço: se falhar, a
mensagem segue com a localidade já fornecida pelo evento, se houver. A busca
tem timeout de 6 segundos e também reconhece o nome do resultado quando ele é
classificado como cidade, vila, município ou condado.

O rótulo aparece no canto inferior direito, em uma linha, sobre fundo
transparente. A fonte diminui para caber na largura da imagem. A fonte
`public/fonts/Assistant.ttf` acompanha o pacote das funções na Vercel para
que o texto não apareça como quadrados. Para pousos no
mar, o mapa usa zoom 3 para mostrar uma área continental mais ampla.

As requisições dos tiles são limitadas globalmente a duas simultâneas por
processo e fazem até três tentativas, com timeout e alternância de subdomínio.
Se faltar um tile dentro do recorte depois das tentativas, a imagem é omitida
e a notificação segue como texto; não envie mapas com quadros cinza. O envio
real usa `app/lib/telegramEvents.ts`, e o teste por modelo usa
`app/api/telegram-test/route.ts`.
