"""Gera todos os desenhos desta pasta (só precisa do Python, sem instalar nada).

    python gerar.py            grava os .svg
    python gerar.py --conferir falha se algum .svg estiver desatualizado

Os números dos pinos são lidos de ../firmware/src/config.h: o desenho e o
firmware não têm como discordar.
"""
import re
import sys
import tempfile
from pathlib import Path

from modulos import *  # noqa: F403

PASTA = Path(__file__).parent
CONFIG = (PASTA / "../firmware/src/config.h").read_text(encoding="utf-8")


def pino(nome):
    return int(re.search(rf"#define {nome} (\d+)", CONFIG)[1])


def pinos3(nome):
    return [int(n) for n in re.search(rf"{nome}\[3\] = \{{([\d, ]+)\}}", CONFIG)[1].split(",")]


INA_SDA, INA_SCL = pino("PIN_INA_SDA"), pino("PIN_INA_SCL")
RECEPTOR, BLK, V_PAINEL = pino("PIN_RX_RECEPTOR"), pino("PIN_TFT_BLK"), pino("PIN_V_PAINEL")
OLED = {"SDA": pino("PIN_OLED_SDA"), "SCL": pino("PIN_OLED_SCL")}
TFT = {"SCL": pino("PIN_TFT_SCLK"), "SDA": pino("PIN_TFT_MOSI"), "RES": pino("PIN_TFT_RST"),
       "DC": pino("PIN_TFT_DC"), "CS": pino("PIN_TFT_CS")}
SERIE, DIRETO = pinos3("PIN_SERIE"), pinos3("PIN_DIRETO_OFF")

PAINEL, BATERIA, RECEP = 0, 1, 2
W, H = 1620, 1130
X_NO, X_REC, X_BAT, X_IN = 1000, 1080, 1130, 1185  # corredores dos fios de potência


# ── Lado esquerdo: ESP32-S3, tela e fio do receptor ────────────────────────
# Uma cor para cada ligação de potência; o vermelho é só o BAT+.
COR_RECEPTOR, COR_BATERIA, COR_PAINEL = "#d6249f", "#8b4a1f", "#009e9e"
COR_CARREGADOR = COR_MENOS_PAINEL = "#6b7f12"
COR_MEDICAO = "#7c8594"


def controle(tipo_tela, comutado=False):
    usados = {INA_SDA, INA_SCL, RECEPTOR}
    usados |= set(OLED.values()) if tipo_tela == "oled" else set(TFT.values()) | {BLK}
    if comutado:
        usados |= set(SERIE) | set(DIRETO) | {V_PAINEL}
    placa, s3 = esp32s3(60, 120, usados)
    fios = [etiqueta(*s3["GND"], "GND", "d"), etiqueta(*s3["3V3 "], "3V3", "d")]
    if tipo_tela == "oled":
        o, t = tela(400, 640, "oled")
        faixas = {"SDA": 325, "SCL": 340}
        ligar = OLED
    else:
        o, t = tela(400, 110, "tft")
        faixas = {"SCL": 288, "SDA": 324, "RES": 336, "DC": 347, "CS": 358}
        ligar = TFT
        x, y = s3[BLK]
        fios.append(fio([(x, y), (32, y), (32, 90), (311, 90), (311, t["BLK"][1]), t["BLK"]], ROXO, 2.5))
    cores = {"SDA": AZUL, "SCL": AMARELO, "RES": VERDE, "DC": "#0e7490", "CS": "#be3f7a"}
    for nome, gpio in ligar.items():
        a, b = s3[gpio], t[nome]
        fios.append(fio([a, (faixas[nome], a[1]), (faixas[nome], b[1]), b], cores[nome], 2.5))
    fios += [etiqueta(*t["GND"], "GND"), etiqueta(*t["VCC"], "3V3")]

    # aviso de fases: receptor (TX) -> resistor -> ESP32 (RX), por baixo de tudo
    a = s3[RECEPTOR]
    fios += [fio([a, (300, a[1]), (300, 1045), (1598, 1045), (1598, 145), (1540, 145)], VERDE, 2.5),
             resistor(800, 1045, "1 kΩ"),
             texto(840, 1036, "aviso de fases: GPIO4 do receptor → GPIO" + str(RECEPTOR) + " do medidor", "m")]
    return placa + o + fios, s3


def i2c(s3, sensor, vcc):
    """Fios do sensor até a ESP32."""
    o = []
    for gpio, nome, x in ((INA_SCL, "SCL", 425), (INA_SDA, "SDA", 405)):
        a, b = s3[gpio], sensor[nome]
        o.append(fio([a, (x, a[1]), (x, b[1]), b], CORES[nome], 2.5))
    return o + [etiqueta(*sensor[vcc], "3V3"), etiqueta(*sensor["GND"], "GND")]


def legenda(corpo, extra="", comutado=False):
    """Só entram as cores que aparecem no desenho."""
    if comutado:
        cores = ((VERMELHO, "BAT+"), (COR_PAINEL, "+ painéis"), (COR_RECEPTOR, "− receptor"), (COR_BATERIA, "− bateria"),
                 (COR_MENOS_PAINEL, "− painéis"), (COR_MEDICAO, "medição (VIN+)"))
    else:
        cores = ((VERMELHO, "BAT+"), (COR_RECEPTOR, "+ receptor"), (COR_BATERIA, "+ bateria"), (COR_PAINEL, "+ painéis"),
                 (COR_CARREGADOR, "IN+ do carregador"))
    cores += ((PRETO, "negativo / GND"), (AZUL, "SDA"), (AMARELO, "SCL"), (VERDE, "aviso do receptor"))
    desenho, o, x = "".join(corpo), [], 60
    for cor, s in cores:
        if f'stroke="{cor}"' not in desenho:
            continue
        o += [f'<path d="M{x} 1092h30" stroke="{cor}" stroke-width="5"/>', texto(x + 38, 1097, s, "m")]
        x += 62 + 7 * len(s)
    return o + [texto(x + 10, 1097, "Etiquetas iguais são ligadas entre si. " + extra, "m")]


# ── Lado direito: potência com medição no positivo ─────────────────────────
def cargas():
    return (equipamento(1330, 110, 210, 130, "Receptor", ["TTGO LoRa32", "conector da bateria"])
            + equipamento(1330, 330, 210, 120, "Bateria", ["Li-ion, 1 célula", "3,0 a 4,2 V"])
            + equipamento(1080, 820, 210, 130, "CN3761", ["carregador solar", "1 célula (4,2 V)"], "#fdf3dc")
            + equipamento(1360, 820, 180, 130, "Painéis", ["2 × 6 V 5 W", "em paralelo"], "#fdf3dc")
            + [texto(1340, 175, "+", "t"), texto(1530, 180, "−", "t e"), texto(1340, 395, "+", "t"), texto(1530, 395, "−", "t e"),
               texto(1530, 150, "GPIO4", "p e")])


def negativos():
    return [fio([(1540, 175), (1572, 175), (1572, 1000), (1185, 1000), (1185, 950)], PRETO, 4),
            fio([(1540, 390), (1572, 390)], PRETO, 4), no(1572, 390, PRETO),
            fio([(1450, 950), (1450, 1000)], PRETO, 4), no(1450, 1000, PRETO),
            texto(1195, 943, "GND"), etiqueta(1185, 1000, "GND"),
            texto(1195, 1022, "terra comum: ligue aqui o GND da ESP32", "m")]


def positivos(ligacoes):
    """`ligacoes`: {canal: (ponto IN+, ponto IN−)}; canal ausente vai direto."""
    o, no_bat = [], []  # no_bat = alturas em que algo sai do nó da bateria
    direto = "direto (não medido)"
    if RECEP in ligacoes:
        mais, menos = ligacoes[RECEP]
        o.append(fio([menos, (X_REC, menos[1]), (X_REC, 170), (1330, 170)], COR_RECEPTOR, 4))
        no_bat.append(mais)
    else:
        o += [fio([(X_NO, 170), (1330, 170)], VERMELHO, 4), texto(1165, 160, direto, "m c")]
        no_bat.append((X_NO, 170))
    if BATERIA in ligacoes:
        mais, menos = ligacoes[BATERIA]
        o.append(fio([menos, (X_BAT, menos[1]), (X_BAT, 390), (1330, 390)], COR_BATERIA, 4))
        no_bat.append(mais)
    else:
        o += [fio([(X_NO, 390), (1330, 390)], VERMELHO, 4), texto(1105, 380, direto, "m c")]
        no_bat.append((X_NO, 390))
    o.append(fusivel(1240, 390))
    if PAINEL in ligacoes:
        mais, menos = ligacoes[PAINEL]
        o += [fio([menos, (X_IN, menos[1]), (X_IN, 820)], COR_CARREGADOR, 4),
              fio([mais, (1450, mais[1]), (1450, 820)], COR_PAINEL, 4)]
    else:
        o += [fio([(1450, 820), (1450, 765), (X_IN, 765), (X_IN, 820)], COR_PAINEL, 4), texto(1318, 755, direto, "m c")]
    # nó da bateria: BAT+ do carregador e tudo que sai dele
    topo = min(no_bat, key=lambda p: p[1])
    o.append(fio([topo, (X_NO, topo[1]), (X_NO, 885), (1080, 885)], VERMELHO, 4))
    for p in no_bat:
        if p is not topo:
            if p[0] != X_NO:
                o.append(fio([p, (X_NO, p[1])], VERMELHO, 4))
            o.append(no(X_NO, p[1], VERMELHO))
    return o + [texto(1090, 890, "BAT+"), texto(1195, 840, "IN+"), texto(1460, 840, "+", "t"),
                texto(1460, 943, "−", "t"), texto(990, 800, "nó BAT+", "m e")]


def com_ina3221(tipo_tela):
    o, s3 = controle(tipo_tela)
    placa, p = ina3221(680, 350)
    o += placa + i2c(s3, p, "VS") + cargas() + negativos()
    x, y = p["VPU"]
    o += [fio([(x, y), (x, 325)], LARANJA, 3), etiqueta(x, 325, "3V3")]
    x, y = p["GND B"]
    o += [fio([(x, y), (x, 290), (1572, 290)], PRETO, 4), no(1572, 290, PRETO)]
    o += positivos({c: (p[f"IN{c + 1}+"], p[f"IN{c + 1}−"]) for c in range(3)})
    return o + [texto(800, 675, "INA3221 visto pelo lado dos componentes", "m c"),
                texto(800, 693, "PV, CRI, WAR e TC ficam soltos", "m c")]


def com_ina228(tipo_tela, canais):
    o, s3 = controle(tipo_tela)
    ligacoes, placas = {}, {}
    if len(canais) == 3:
        lugares = {RECEP: 150, BATERIA: 380, PAINEL: 610}
        for y in (350, 580):  # cabos STEMMA QT entre as placas
            o += [f'<path d="M{790 + 12 * i} {y - 6}v42" stroke="{c}" stroke-width="5"/>'
                  for i, c in enumerate((PRETO, VERMELHO, AZUL, AMARELO))]
        o.append(texto(775, 370, "cabo Qwiic", "m e"))
    else:
        lugares = {canais[0]: 380}
    for c, y in lugares.items():
        placa, p = ina228(690, y, f"nº {c + 1}" if len(canais) == 3 else "INA228",
                          ponte={RECEP: COR_RECEPTOR, BATERIA: COR_BATERIA, PAINEL: COR_CARREGADOR}[c])
        o += placa
        if len(canais) == 3:
            o.append(texto(792, y + 76, ("0x40", "0x41", "0x44")[c], "p w c"))
        placas[c], ligacoes[c] = p, (p["VIN+"], p["VIN−"])
    principal = placas[BATERIA] if len(canais) == 3 else placas[canais[0]]
    y0 = 836 if len(canais) == 3 else 606
    o += [texto(800, y0, "ponha um fio curto entre VBUS e VIN−", "m c"),
          texto(800, y0 + 18, "o jumper VBUS do verso fica aberto", "m c")]
    return o + i2c(s3, principal, "VIN") + cargas() + negativos() + positivos(ligacoes)


# ── INA228 comutada por MOSFETs (medição no negativo) ──────────────────────
NOMES = ("painel", "bateria", "receptor")


def com_comutador(tipo_tela):
    o, s3 = controle(tipo_tela, comutado=True)
    for c in range(3):
        for gpio, nome in ((SERIE[c], f"S{c + 1}"), (DIRETO[c], f"D{c + 1}")):
            x, y = s3[gpio]
            o.append(etiqueta(x, y, nome, "d" if x > 160 else "e", VERDE if nome[0] == "S" else ROXO))
    o.append(etiqueta(*s3[V_PAINEL], "VP", "e", COR_PAINEL))
    placa, p = ina228(690, 380, ponte=False)
    o += placa + i2c(s3, p, "VIN")
    o += (equipamento(1330, 110, 210, 130, "Receptor", ["TTGO LoRa32", "conector da bateria"])
          + equipamento(1330, 330, 210, 140, "Bateria", ["Li-ion, 1 célula"])
          + equipamento(1080, 820, 210, 130, "CN3761", ["carregador solar", "1 célula (4,2 V)"], "#fdf3dc")
          + equipamento(1360, 820, 180, 130, "Painéis", ["2 × 6 V 5 W", "em paralelo"], "#fdf3dc"))
    # positivos, direto
    o += [fio([(1255, 820), (1255, 150), (1330, 150)], VERMELHO, 4),
          fio([(1255, 370), (1330, 370)], VERMELHO, 4), fusivel(1293, 370), no(1255, 370, VERMELHO),
          fio([(1420, 820), (1420, 770), (1140, 770), (1140, 820)], COR_PAINEL, 4),
          etiqueta(1255, 735, "BAT+", "d"), etiqueta(1420, 795, "VP", "e", COR_PAINEL)]
    # negativos: cada um entra numa chave
    corredor_m, corredor_g = 1030, 985
    for c, y in ((RECEP, 150), (BATERIA, 380), (PAINEL, 610)):
        cor = {RECEP: COR_RECEPTOR, BATERIA: COR_BATERIA, PAINEL: COR_MENOS_PAINEL}[c]
        meio = y + 50
        o.append(fio([(1500, 820), (1500, meio), (1230, meio)] if c == PAINEL else [(1330, meio), (1230, meio)], cor, 4))
        o += [fio([(1080, y + 30), (corredor_m, y + 30)], COR_MEDICAO, 4), fio([(1080, y + 60), (corredor_g, y + 60)], PRETO, 4),
              caixa(1080, y, 150, 100, "#e9f5ef", "#16825d"), texto(1155, y + 24, f"Chave {c + 1}", "t c"),
              texto(1155, y + 43, NOMES[c], "m c"),
              texto(1088, y + 64, f"S{c + 1} (GPIO{SERIE[c]}): mede", "p"),
              texto(1088, y + 84, f"D{c + 1} (GPIO{DIRETO[c]}): abre", "p")]
    menos, mais = p["VIN−"], p["VIN+"]
    o += [fio([(1080, 180), (corredor_m, 180), (corredor_m, 640), (1080, 640)], COR_MEDICAO, 4), fio([mais, (corredor_m, mais[1])], COR_MEDICAO, 4),
          no(corredor_m, mais[1], COR_MEDICAO), no(corredor_m, 410, COR_MEDICAO),
          fio([(1080, 210), (corredor_g, 210), (corredor_g, 885), (1080, 885)], PRETO, 4), fio([menos, (corredor_g, menos[1])], PRETO, 4),
          no(corredor_g, menos[1], PRETO), no(corredor_g, 670, PRETO),
          etiqueta(corredor_g, 850, "GND"), etiqueta(*p["VBUS"], "BAT+", "d"),
          texto(1088, 890, "GND"), texto(1150, 840, "IN+"), texto(1282, 840, "BAT+", "e"),
          texto(1340, 155, "+", "t"), texto(1340, 205, "−", "t"), texto(1340, 375, "+", "t"), texto(1340, 435, "−", "t"),
          texto(1430, 840, "+", "t"), texto(1510, 840, "−", "t"), texto(1530, 150, "GPIO4", "p e"),
          texto(800, 606, "o jumper VBUS do verso fica aberto", "m c"),
          caixa(1330, 545, 232, 74, "#fdecec", VERMELHO), texto(1446, 570, "NÃO ligue o GND do receptor", "p c"),
          texto(1446, 588, "ao medidor: a corrente desviaria", "p c"), texto(1446, 606, "do resistor de medição.", "p c")]
    return o


def nmos(x, y, nome, papel="", lado=1):
    """MOSFET N com o diodo interno. Porta à esquerda; dreno em cima."""
    o = [f'<path d="M{x - 46} {y}H{x - 22}M{x - 22} {y - 20}V{y + 20}M{x - 14} {y - 24}V{y - 12}M{x - 14} {y - 6}V{y + 6}M{x - 14} {y + 12}V{y + 24}'
         f'M{x - 14} {y - 18}H{x}V{y - 40}M{x - 14} {y + 18}H{x}V{y + 40}M{x - 14} {y}H{x}V{y + 18}'
         f'M{x} {y - 28}H{x + 20}V{y - 8}M{x + 20} {y + 8}V{y + 28}H{x}M{x + 12} {y - 8}H{x + 28}" fill="none" stroke="{PRETO}" stroke-width="2.5"/>',
         f'<path d="M{x - 13} {y}l9 -5v10zM{x + 20} {y - 8}l-8 16h16z" fill="{PRETO}"/>',
         texto(x + 38, y - 2, nome, "t"), texto(x + 38, y + 16, papel, "m")]
    return o, {"G": (x - 46, y), "D": (x, y - 40), "S": (x, y + 40)}


def terra(x, y):
    return f'<path d="M{x} {y - 14}V{y}M{x - 14} {y}h28M{x - 9} {y + 5}h18M{x - 4} {y + 10}h8" stroke="{PRETO}" stroke-width="2.5" fill="none"/>'


def circuito_chave():
    f = lambda p, cor=PRETO: fio(p, cor, 2.5, 0)  # noqa: E731
    qd, d = nmos(420, 230, "QD")
    qs, s = nmos(690, 230, "QS")
    q, k = nmos(250, 370, "2N7002")
    o = [f([(420, 190), (420, 130), (690, 130), (690, 190)]), f([(555, 130), (555, 105)]), no(555, 130, PRETO),
         texto(555, 96, "negativo da carga (painel, bateria ou receptor)", "t c"),
         # QD: ligado pelo resistor ao BAT+, desligado pelo 2N7002
         f([(250, 130), (250, 330)], VERMELHO), resistor(250, 175, "100 kΩ", True), texto(250, 120, "BAT+", "t c"),
         f([(250, 230), d["G"]]), f([(250, 232), (250, 330)]), no(250, 230, PRETO),
         f([(120, 370), k["G"]], ROXO), texto(112, 375, "Dn", "t e"), texto(112, 393, "(GPIO)", "m e"),
         f([(160, 370), (160, 470)]), no(160, 370, ROXO), resistor(160, 425, "100 kΩ", True), terra(160, 480),
         f([(250, 410), (250, 470)]), terra(250, 480),
         f([d["S"], (420, 470)]), terra(420, 480), texto(432, 400, "caminho direto", "m"),
         # QS: desligado por padrão, ligado pelo GPIO
         f([(540, 230), s["G"]], VERDE), texto(532, 235, "Sn", "t e"), texto(532, 253, "(GPIO)", "m e"),
         f([(590, 230), (590, 470)]), no(590, 230, VERDE), resistor(590, 345, "100 kΩ", True), terra(590, 480),
         f([s["S"], (690, 470)], VERDE), resistor(690, 395, "15 mΩ, na placa INA228", True), terra(690, 480),
         texto(704, 350, "VIN+", "p"), texto(704, 445, "VIN−", "p")]
    o += qd + qs + q
    # divisor da tensão do painel
    o += [caixa(40, 530, 380, 200, "#f8fafc", "#cbd5e1"), texto(60, 558, "Tensão do painel (uma vez só)", "t"),
          f([(130, 590), (130, 700)]), texto(130, 584, "painéis +", "m c"), resistor(130, 622, "100 kΩ", True),
          f([(130, 652), (250, 652)], COR_PAINEL), no(130, 652, COR_PAINEL), texto(258, 657, f"VP → GPIO{V_PAINEL}", "t"),
          resistor(130, 680, "47 kΩ", True), terra(130, 716)]
    linhas = [("", "Dn", "Sn", "QD", "QS", "Corrente passa por"),
              ("Medidor sem energia", "0", "0", "ligado", "aberto", "caminho direto"),
              ("Não medindo este canal", "0", "0", "ligado", "aberto", "caminho direto"),
              ("Trocando (2 ms)", "0", "1", "ligado", "ligado", "os dois"),
              ("Medindo este canal", "1", "1", "aberto", "ligado", "resistor de medição")]
    colunas = (980, 1165, 1200, 1240, 1300, 1370)
    o += [caixa(960, 90, 590, 210, "#f8fafc", "#cbd5e1"), texto(980, 118, "O que cada estado faz", "t")]
    for i, l in enumerate(linhas):
        o += [texto(cx, 150 + 32 * i, v, "p" if i == 0 else "m") for cx, v in zip(colunas, l)]
    o += [caixa(960, 330, 590, 170, "#f8fafc", "#cbd5e1"), texto(980, 358, "Pinos de cada chave", "t")]
    for i, l in enumerate([("Chave", "Dn (abre o direto)", "Sn (liga a medição)")]
                          + [(f"{c + 1} · {NOMES[c]}", f"GPIO{DIRETO[c]}", f"GPIO{SERIE[c]}") for c in range(3)]):
        o += [texto(cx, 390 + 30 * i, v, "p" if i == 0 else "m") for cx, v in zip((980, 1140, 1330), l)]
    o += [caixa(450, 530, 1100, 200, "#fdecec", VERMELHO), texto(470, 558, "Antes de ligar o receptor", "t"),
          texto(470, 588, "• Só MOSFET canal N que ligue bem com 3 V (Vgs(th) máxima de 2,5 V, de preferência abaixo de 2 V).", "m"),
          texto(470, 612, "• Monte com o dreno (D) para o lado da carga e a fonte (S) para o GND ou o resistor.", "m"),
          texto(470, 636, "• Com o medidor desligado e a bateria conectada, cada negativo deve ter continuidade com o GND.", "m"),
          texto(470, 660, "• O GND do receptor, dos painéis e da bateria não pode tocar o do medidor por outro caminho (cabo USB, malha de antena).", "m"),
          texto(470, 684, "• O desenho mostra uma chave. São três: 6 MOSFETs de potência, 3 × 2N7002, 9 × 100 kΩ, mais o divisor (100 kΩ e 47 kΩ).", "m")]
    return o


# ── Pinagens ───────────────────────────────────────────────────────────────
def pinagem_ina3221():
    o, p = ina3221(230, 120)
    esquerda = {"VS": "3V3 da ESP32", "GND": "GND", "SCL": f"GPIO{INA_SCL}", "SDA": f"GPIO{INA_SDA}",
                "PV": "solto", "CRI": "solto", "WAR": "solto", "TC": "solto"}
    for nome, s in esquerda.items():
        x, y = p[nome]
        o += [f'<path d="M{x - 9} {y}H{x - 30}" stroke="{PRETO}"/>', texto(x - 36, y + 5, s, "m e" if s == "solto" else "p e")]
    direita = {"IN3+": "nó BAT+", "IN3−": "receptor +", "IN2+": "nó BAT+", "IN2−": "fusível → bateria +",
               "IN1+": "painéis +", "IN1−": "CN3761 IN+"}
    for nome, s in direita.items():
        x, y = p[nome]
        o += [f'<path d="M{x + 12} {y}H{x + 40}" stroke="{PRETO}"/>', texto(x + 46, y + 5, s, "p")]
    o += [texto(278, 108, "3V3", "p c"), texto(341, 108, "terra comum", "p c"),
          texto(350, 448, "Lado dos componentes", "t c")]
    # verso: espelhado
    x0, y0 = 760, 120
    o += [caixa(x0, y0, 240, 300, "#4b1f6b", "#2c0f42", 6)]
    o += [circulo(x0 + a, y0 + b, 9, "#fff", "#9aa3ad", 3) for a, b in ((58, 26), (218, 278), (90, 278))]
    for i, n in enumerate(INA3221_CANAIS):
        py = y0 + 62 + 38 * i + 10 * (i // 2)
        o += [ilha(x0 + 18, py, 11), texto(x0 + 34, py + 4.5, "V" + n, "p w")]
    for i, n in enumerate(("GND", "GND", "VPU")):
        o += [ilha(x0 + 108 + 42 * i, y0 + 26, 11), texto(x0 + 108 + 42 * i, y0 + 56, n, "p w c")]
    for i, n in enumerate(INA3221_LATERAL):
        py = y0 + 78 + 22 * i
        o += [ilha(x0 + 226, py, 7, i == 0), texto(x0 + 212, py + 4.5, n, "p w e")]
    o += [texto(880, 448, "Verso (só aqui + e − estão escritos)", "t c")]
    o += [caixa(40, 480, 500, 200, "#e9f5ef", VERDE), texto(60, 508, "✓ Versão certa", "t"),
          texto(60, 534, "Tem três ilhas grandes marcadas VPU, GND e GND.", "m"),
          texto(60, 556, "Cada canal tem os próprios IN+ e IN−, sem ligação com os outros.", "m"),
          texto(60, 588, "Teste (tudo desligado, multímetro em continuidade):", "p"),
          texto(60, 610, "• IN1+ com IN2+, IN1+ com IN3+ e IN2+ com IN3+: não pode apitar;", "m"),
          texto(60, 632, "• IN1+ com IN1− (e nos outros canais): apita, é o resistor R100.", "m"),
          texto(60, 654, "• qualquer IN com GND ou VS: não pode apitar.", "m")]
    o += [caixa(570, 480, 590, 200, "#fdecec", VERMELHO), texto(590, 508, "✗ Versão antiga: não use neste circuito", "t"),
          texto(590, 534, "Não tem as marcas VPU, GND, GND nas ilhas grandes. Nela os três IN+ são unidos:", "m"),
          texto(590, 556, "o painel ficaria ligado direto na bateria, sem passar pelo carregador.", "m"),
          texto(590, 588, "Endereço I²C", "p"),
          texto(590, 610, "Deixe abertos os pares de ilhas A0 da borda de baixo (VS, SCL, SDA, GND): 0x40.", "m"),
          texto(590, 632, "Um pingo de solda muda para 0x41 (VS), 0x42 (SDA) ou 0x43 (SCL), e o firmware", "m"),
          texto(590, 654, "deixa de encontrar a placa.", "m")]
    return o


def pinagem_ina228():
    o, p = ina228(250, 120)
    for nome, s in {"VIN": "3V3 da ESP32", "GND": "GND", "SCL": f"GPIO{INA_SCL}", "SDA": f"GPIO{INA_SDA}",
                    "VBUS pino": "repete o parafuso", "VIN− pino": "repete o parafuso", "VIN+ pino": "repete o parafuso", "ALRT": "solto"}.items():
        x, y = p[nome]
        o += [f'<path d="M{x - 9} {y}H{x - 26}" stroke="{PRETO}"/>', texto(x - 32, y + 5, s, "p e" if x and nome[0] in "VGS" and "repete" not in s else "m e")]
    o += [texto(500, p["VIN−"][1] + 5, "VIN−: sai a corrente", "p"), texto(500, p["VBUS"][1] + 5, "VBUS: fio curto até VIN−", "p"),
          texto(500, p["VIN+"][1] + 5, "VIN+: entra a corrente", "p"),
          texto(360, 348, "Frente (girada: parafusos à direita)", "t c")]
    x0 = 780
    o += [caixa(x0, 120, 280, 200, "#20242b", "#0d1015", 12)]
    o += [circulo(x0 + a, 142, 8, "#fff", "#c9a227", 3) for a in (22, 258)]
    for i, n in enumerate(("V+", "VBus", "V−")):
        o += [circulo(x0 + 100 + 40 * i, 172, 10, "#b9bfc8", "#5b626c", 2), texto(x0 + 100 + 40 * i, 200, n, "p w c")]
    o += [caixa(x0 + 104, 134, 32, 18, "#c9a227", "#7c6311", 2), f'<path d="M{x0 + 120} 134v18" stroke="#20242b" stroke-width="4"/>',
          texto(x0 + 144, 148, "aberto", "p w")]
    for i, n in enumerate(("A0", "A1")):
        yy = 222 + 26 * i
        o += [caixa(x0 + 24, yy, 32, 18, "#c9a227", "#7c6311", 2), f'<path d="M{x0 + 40} {yy}v18" stroke="#20242b" stroke-width="4"/>',
              texto(x0 + 64, yy + 14, n, "p w")]
    o += [texto(x0 + 100, 249, "endereço", "p w"), texto(x0 + 140, 348, "Verso", "t c")]
    o += [caixa(40, 380, 1120, 160, "#f8fafc", "#cbd5e1"), texto(60, 408, "Endereço de cada placa", "t")]
    for i, l in enumerate((("Placa", "Mede", "Solda no verso", "Endereço"), ("nº 1", "painel", "nenhuma", "0x40"),
                           ("nº 2", "bateria", "A0", "0x41"), ("nº 3", "receptor", "A1", "0x44"))):
        o += [texto(cx, 436 + 25 * i, v, "p" if i == 0 else "m") for cx, v in zip((60, 150, 260, 410), l)]
    o += [texto(600, 408, "Fique atento", "t"),
          texto(600, 436, "• VIN (no lado dos sinais) é a alimentação da placa, 3V3. VIN+ é a corrente medida.", "m"),
          texto(600, 461, "• Com uma placa só, qualquer endereço serve: escolha no botão o que ela mede.", "m"),
          texto(600, 486, "• Sem o fio VBUS–VIN− a tensão aparece como zero.", "m"),
          texto(600, 511, "• Na versão com MOSFETs, VBUS vai ao nó BAT+, e não a VIN−.", "m")]
    return o


def pinagem_esp32():
    usos = {INA_SCL: "SCL do sensor", INA_SDA: "SDA do sensor", RECEPTOR: "aviso do receptor (1 kΩ)",
            0: "botão BOOT da placa", BLK: "TFT: BLK", V_PAINEL: "comutador: tensão do painel (VP)"}
    usos |= {g: f"OLED: {n}" for n, g in OLED.items()} | {g: f"TFT: {n}" for n, g in TFT.items()}
    usos |= {g: f"comutador: S{i + 1}" for i, g in enumerate(SERIE)} | {g: f"comutador: D{i + 1}" for i, g in enumerate(DIRETO)}
    o, p = esp32s3(500, 110, set(usos))
    cor = lambda s: ROXO if "comut" in s else AZUL if "TFT" in s or "OLED" in s else VERDE  # noqa: E731
    for g, s in (usos | {"GND": "terra comum, sensor e tela", "3V3 ": "sensor e tela"}).items():
        x, y = p[g]
        d = 1 if x > 600 else -1
        c = cor(s) if isinstance(g, int) else CORES[g.strip()]
        o += [f'<path d="M{x + 10 * d} {y}h{34 * d}" stroke="{c}" stroke-width="3"/>',
              f'<text x="{x + 52 * d}" y="{y + 5}" class="p {"" if d == 1 else "e"}" style="fill:{c};font-size:14px">{s}</text>']
    o += [texto(40, 840, "Verde: sempre · Azul: conforme a tela · Roxo: só com o comutador de MOSFETs", "m"),
          texto(40, 862, "Não use GPIO35, 36 e 37 (ligados à memória da N16R8). Os apagados não são usados pelo firmware.", "m"),
          texto(40, 884, "O sensor e a tela recebem 3,3 V. Não alimente nada disso pelo pino 5V.", "m")]
    return o


def pinagem_telas():
    o = []
    for tipo, x, y, liga in (("oled", 330, 160, {"GND": "GND", "VCC": "3V3"} | {k: f"GPIO{v}" for k, v in OLED.items()}),
                             ("tft", 860, 120, {"GND": "GND", "VCC": "3V3", "BLK": f"GPIO{BLK}"} | {k: f"GPIO{v}" for k, v in TFT.items()})):
        placa, p = tela(x, y, tipo)
        o += placa
        for n, s in liga.items():
            px, py = p[n]
            o += [f'<path d="M{px - 9} {py}h-26" stroke="{PRETO}"/>', texto(px - 41, py + 5, s, "p e")]
    return o + [caixa(40, 410, 1140, 96, "#fdf3dc", "#c79200"),
                texto(60, 438, "A ordem dos pinos muda de fabricante para fabricante: siga o nome impresso, não a posição.", "t"),
                texto(60, 464, "Várias OLED trazem VCC e GND trocados em relação a este desenho; inverter os dois queima a tela.", "m"),
                texto(60, 486, "No TFT, SCL e SDA são relógio e dados do SPI, não I²C. BLK pode aparecer como BL ou LED, e RES como RST.", "m")]


def pinagem_mosfets():
    o = [texto(200, 118, "DPAK (TO-252)", "t c"), caixa(150, 130, 100, 34, "#c5cad1", "#7b828c", 3), texto(200, 152, "D", "p c"),
         caixa(140, 164, 120, 96, "#20242b", "#0d1015", 4),
         texto(200, 312, "o mais comum nos reguladores", "m c"), texto(200, 330, "da placa-mãe", "m c")]
    for x, n in ((160, "G"), (240, "S")):
        o += [caixa(x - 8, 260, 16, 26, "#c5cad1", "#7b828c", 2), texto(x, 254, n, "p w c")]
    o += [texto(560, 118, "SO-8 / DFN 5×6", "t c"), caixa(490, 164, 140, 90, "#20242b", "#0d1015", 4), circulo(506, 238, 5, "#9aa3ad")]
    for i in range(4):
        x = 508 + 35 * i
        o += [caixa(x - 7, 144, 14, 20, "#c5cad1", "#7b828c", 2), caixa(x - 7, 254, 14, 20, "#c5cad1", "#7b828c", 2),
              texto(x, 180, "D", "p w c"), texto(x, 292, "SSSG"[i], "p c")]
    o += [texto(560, 316, "a marca redonda indica o pino 1 (S)", "m c"), texto(560, 334, "SO-8 com dois MOSFETs tem outra ordem", "m c")]
    o += [texto(900, 118, "2N7002 (SOT-23)", "t c"), caixa(860, 164, 80, 56, "#20242b", "#0d1015", 4),
          caixa(892, 142, 16, 22, "#c5cad1", "#7b828c", 2), texto(900, 182, "D", "p w c")]
    for x, n in ((876, "G"), (924, "S")):
        o += [caixa(x - 8, 220, 16, 22, "#c5cad1", "#7b828c", 2), texto(x, 212, n, "p w c")]
    o += [texto(900, 312, "marcação comum: 702, 7002 ou K72", "m c")]
    return o + [caixa(40, 360, 1020, 150, "#fdf3dc", "#c79200"), texto(60, 388, "Confirme sempre na ficha técnica do código impresso na peça", "t"),
                texto(60, 416, "Teste rápido, com o multímetro em diodo e a peça fora da placa:", "p"),
                texto(60, 440, "1. ponta vermelha em S e preta em D: cerca de 0,5 V. Invertendo: aberto. (Canal P dá o contrário: não serve.)", "m"),
                texto(60, 464, "2. encoste 3 V entre G e S, positivo no G: D e S marcam quase zero nos dois sentidos.", "m"),
                texto(60, 488, "3. junte G com S por um instante: D e S voltam a abrir. Se não abrir ou não fechar, descarte.", "m")]


def visao_geral():
    seta = lambda x1, y1, x2, y2, c, s="": (f'<path d="M{x1} {y1}L{x2} {y2}" stroke="{c}" stroke-width="4" marker-end="url(#a{c[1:]})"/>'  # noqa: E731
                                           + (texto((x1 + x2) / 2, (y1 + y2) / 2 - 10, s, "m c") if s else ""))
    o = ["<defs>" + "".join(f'<marker id="a{c[1:]}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4.5" markerHeight="4.5" orient="auto">'
                            f'<path d="M0 0L10 5L0 10z" fill="{c}"/></marker>' for c in (VERMELHO, COR_PAINEL, COR_BATERIA, COR_RECEPTOR, AZUL, VERDE)) + "</defs>"]
    o += equipamento(40, 120, 170, 90, "Painel solar", [], "#fdf3dc") + equipamento(330, 120, 170, 90, "Carregador", ["CN3761"], "#fdf3dc")
    o += equipamento(620, 120, 170, 90, "Bateria", ["1 célula"]) + equipamento(620, 270, 170, 90, "Receptor", ["de radiossondas"])
    o += [seta(210, 165, 326, 165, COR_PAINEL), f'<path d="M500 165H545" stroke="{VERMELHO}" stroke-width="4"/>',
          seta(545, 165, 616, 165, COR_BATERIA),
          f'<path d="M545 165V315H616" stroke="{COR_RECEPTOR}" stroke-width="4" fill="none" marker-end="url(#a{COR_RECEPTOR[1:]})"/>', no(545, 165, VERMELHO)]
    for x, y, n in ((262, 165, "1"), (575, 165, "2"), (575, 315, "3")):
        o += [circulo(x, y, 17, "#ffe08a", PRETO, 2), texto(x, y + 5.5, n, "t c")]
    o += [caixa(40, 270, 460, 90, "#e9f5ef", VERDE), texto(270, 308, "Medidor: ESP32-S3 + sensor + tela", "t c"),
          texto(270, 330, "lê os pontos 1, 2 e 3 sem parar, por horas, mesmo sem internet", "m c"),
          seta(616, 340, 506, 340, VERDE), texto(560, 364, "diz a fase", "m c")]
    o += equipamento(920, 270, 240, 90, "Site Sondas", ["gráficos e consumo por fase"], "#e8f0fd")
    o += equipamento(920, 120, 240, 90, "Celular na mesma rede", ["http://medidor.local"], "#e8f0fd")
    o += [f'<path d="M270 360V410H1040V368" stroke="{AZUL}" stroke-width="4" fill="none" marker-end="url(#a{AZUL[1:]})"/>',
          texto(655, 402, "WiFi, a cada minuto", "m c"),
          f'<path d="M880 410V165H914" stroke="{AZUL}" stroke-width="4" fill="none" marker-end="url(#a{AZUL[1:]})"/>', no(880, 410, AZUL)]
    return o


def gerar(pasta):
    telas = {"oled": "tela OLED", "tft": "display TFT"}
    unidade = {"painel": PAINEL, "bateria": BATERIA, "receptor": RECEP}
    for t, nome in telas.items():
        def desenho(arquivo, titulo, sub, corpo, comutado=False):
            salvar(pasta / f"{arquivo}-{t}.svg", f"{titulo} + {nome}", W, H, corpo + legenda(corpo, comutado=comutado), sub)
        desenho("ina3221", "INA3221", "Os três canais ao mesmo tempo. Fios de potência de 0,5 mm² ou mais; os de sinal, até 20 cm.", com_ina3221(t))
        desenho("ina228x3", "Três placas INA228", "Endereço no verso: nº 1 sem solda, nº 2 com A0 fechado, nº 3 com A1 fechado.", com_ina228(t, (0, 1, 2)))
        for quem, c in unidade.items():
            desenho(f"ina228-{quem}", f"Uma INA228 medindo {'a' if c == BATERIA else 'o'} {quem}",
                    "Escolha o mesmo item na tela “A placa mede”. Desligue painel e bateria antes de mudar a placa de lugar.", com_ina228(t, (c,)))
        desenho("ina228-comutado", "Uma INA228 comutada por MOSFETs",
                "A corrente é medida nos negativos. O circuito de cada chave está em comutador.svg.", com_comutador(t), comutado=True)
    salvar(pasta / "comutador.svg", "Circuito de uma chave do comutador", 1590, 760, circuito_chave())
    salvar(pasta / "pinagem-ina3221.svg", "Pinagem: INA3221", 1200, 710, pinagem_ina3221())
    salvar(pasta / "pinagem-ina228.svg", "Pinagem: INA228 (Adafruit 5832)", 1200, 570, pinagem_ina228())
    salvar(pasta / "pinagem-esp32s3.svg", "Pinagem: ESP32-S3 DevKitC-1 N16R8", 1200, 910, pinagem_esp32(), "Vista de cima, com as portas USB para cima.")
    salvar(pasta / "pinagem-telas.svg", "Pinagem: telas", 1220, 530, pinagem_telas())
    salvar(pasta / "pinagem-mosfets.svg", "Pinagem: MOSFETs canal N", 1100, 540, pinagem_mosfets(), "Vistos de cima. São as ordens mais comuns.")
    salvar(pasta / "visao-geral.svg", "Medidor de energia do receptor", 1200, 440, visao_geral(), "Os círculos amarelos são os pontos medidos.")


def main():
    if "--conferir" not in sys.argv:
        gerar(PASTA)
        return
    with tempfile.TemporaryDirectory() as tmp:
        gerar(Path(tmp))
        novos = {f.name: f.read_text(encoding="utf-8") for f in Path(tmp).glob("*.svg")}
    atuais = {f.name: f.read_text(encoding="utf-8") for f in PASTA.glob("*.svg")}
    ruins = sorted(n for n in novos.keys() | atuais.keys() if novos.get(n) != atuais.get(n))
    if ruins:
        sys.exit(f"desatualizados, rode python gerar.py: {ruins}")
    print(f"{len(novos)} desenhos em dia")


if __name__ == "__main__":
    main()
