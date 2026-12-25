"""Peças dos desenhos: traços básicos e as placas, com a posição real dos pinos.

Cada placa devolve (elementos SVG, {nome do pino: (x, y)}).
"""

PRETO, VERMELHO, AZUL, AMARELO, LARANJA, VERDE, ROXO = (
    "#1b1f24", "#d02f2f", "#1f6fd1", "#c79200", "#d9730d", "#16825d", "#7a3fb0")
CORES = {"3V3": LARANJA, "GND": PRETO, "SDA": AZUL, "SCL": AMARELO, "BAT+": VERMELHO}

ESTILO = """<style>
text{font-family:'Segoe UI',Roboto,Arial,sans-serif;font-size:14px;fill:#1b1f24}
.h{font-size:26px;font-weight:700}.t{font-size:16px;font-weight:700}.m{font-size:13px;fill:#4b5563}
.p{font-size:12px;font-weight:600}.w{fill:#fff}.c{text-anchor:middle}.e{text-anchor:end}
</style>"""


def texto(x, y, s, classe=""):
    s = str(s).replace("&", "&amp;").replace("<", "&lt;")
    return f'<text x="{x}" y="{y}" class="{classe}">{s}</text>'


def caixa(x, y, w, h, cor="#f3f5f8", borda="#6b7280", r=8, extra=""):
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{cor}" stroke="{borda}" stroke-width="1.5"{extra}/>'


def circulo(x, y, r, cor, borda="none", w=0):
    return f'<circle cx="{x}" cy="{y}" r="{r}" fill="{cor}" stroke="{borda}" stroke-width="{w}"/>'


def fio(pontos, cor=PRETO, w=3, r=8):
    """Fio com cantos arredondados e contorno branco, para o cruzamento aparecer."""
    d = f"M{pontos[0][0]} {pontos[0][1]}"
    for (x0, y0), (x1, y1), (x2, y2) in zip(pontos, pontos[1:], pontos[2:]):
        def perto(xa, ya):
            dist = abs(xa - x1) + abs(ya - y1)
            k = min(r, dist / 2) / dist if dist else 0
            return x1 + (xa - x1) * k, y1 + (ya - y1) * k
        (ax, ay), (bx, by) = perto(x0, y0), perto(x2, y2)
        d += f" L{ax:g} {ay:g} Q{x1} {y1} {bx:g} {by:g}"
    d += f" L{pontos[-1][0]} {pontos[-1][1]}"
    return "".join(f'<path d="{d}" fill="none" stroke="{c}" stroke-width="{l}" stroke-linecap="butt"/>'
                   for c, l in (("#fff", w + 5), (cor, w)))


def no(x, y, cor):
    return circulo(x, y, 6, cor)


def etiqueta(x, y, nome, lado="e", cor=None):
    """Etiqueta colorida: todas com o mesmo nome estão ligadas entre si."""
    cor, w = cor or CORES[nome], 12 + 8 * len(nome)
    x0 = x - 14 - w if lado == "e" else x + 14
    ponta = x0 + w if lado == "e" else x0
    return (f'<path d="M{x} {y}H{ponta}" stroke="{cor}" stroke-width="3"/>'
            + f'<rect x="{x0}" y="{y - 10}" width="{w}" height="20" rx="10" fill="{cor}"/>'
            + texto(x0 + w / 2, y + 4.5, nome, "p w c"))


def ilha(x, y, r=7, quadrada=False):
    if quadrada:
        return (f'<rect x="{x - r}" y="{y - r}" width="{2 * r}" height="{2 * r}" fill="#d9dde3"/>'
                + circulo(x, y, r * .5, "#11151c"))
    return circulo(x, y, r, "#d9dde3") + circulo(x, y, r * .5, "#11151c")


# ── INA3221: módulo comum, com "VPU GND GND" na borda ───────────────────────
INA3221_LATERAL = ("VS", "GND", "SCL", "SDA", "PV", "CRI", "WAR", "TC")
INA3221_CANAIS = ("IN3+", "IN3−", "IN2+", "IN2−", "IN1+", "IN1−")  # de cima para baixo


def ina3221(x, y, placa="#20242b"):
    """Lado dos componentes. 240 x 300."""
    o = [caixa(x, y, 240, 300, placa, "#0d1015", 6)]
    o += [circulo(x + a, y + b, 9, "#fff", "#9aa3ad", 3) for a, b in ((182, 26), (22, 278), (150, 278))]
    pinos = {}
    o.append(f'<rect x="{x + 28}" y="{y + 10}" width="124" height="34" fill="none" stroke="#fff"/>')
    for i, nome in enumerate(("VPU", "GND A", "GND B")):
        px = x + 48 + 42 * i
        pinos[nome] = (px, y + 26)
        o += [ilha(px, y + 26, 11), texto(px, y + 58, nome[:3], "p w c")]
    for i, nome in enumerate(INA3221_LATERAL):
        py = y + 78 + 22 * i
        pinos[nome if nome != "GND" else "GND"] = (x + 14, py)
        o += [ilha(x + 14, py, 7, i == 0), texto(x + 26, py + 4.5, nome, "p w")]
    for i, nome in enumerate(INA3221_CANAIS):
        py = y + 62 + 38 * i + 10 * (i // 2)
        pinos[nome] = (x + 222, py)
        o += [ilha(x + 222, py, 11), texto(x + 206, py + 4.5, nome, "p w e")]
        if i % 2 == 0:
            o += [f'<rect x="{x + 206}" y="{py - 16}" width="32" height="70" fill="none" stroke="#fff"/>',
                  caixa(x + 122, py + 6, 42, 24, "#3b424d", "#c9ced6", 2), texto(x + 143, py + 22.5, "R100", "p w c")]
    o += [caixa(x + 74, y + 150, 34, 34, "#0b0d11", "#4b5563", 2), texto(x + 91, y + 202, "INA3221", "p w c")]
    return o, pinos


# ── INA228: Adafruit 5832 ──────────────────────────────────────────────────
INA228_PINOS = ("VIN", "GND", "SCL", "SDA", "VBUS", "VIN−", "VIN+", "ALRT")


def ina228(x, y, nome="INA228", ponte=VERMELHO):
    """Vista de frente, girada 90° para a direita (parafusos à direita). 220 x 200.

    `ponte`: fio curto entre os parafusos VBUS e VIN− (a placa lê a tensão por ele); o valor é a cor do fio, a mesma da ligação do VIN−.
    """
    o = [caixa(x, y, 220, 200, "#20242b", "#0d1015", 12)]
    o += [circulo(x + a, y + b, 8, "#fff", "#c9a227", 3) for a, b in ((196, 20), (196, 180))]
    pinos = {}
    for i, p in enumerate(INA228_PINOS):
        py = y + 23 + 22 * i
        pinos[p + (" pino" if 3 < i < 7 else "")] = (x + 12, py)
        o += [ilha(x + 12, py, 7), texto(x + 24, py + 4.5, p, "p w")]
    for yy in (y, y + 182):  # conectores STEMMA QT / Qwiic
        o.append(caixa(x + 88, yy, 60, 18, "#efe6d2", "#a79b7d", 3))
    o += [caixa(x + 170, y + 38, 50, 124, "#3fa35b", "#23663a", 4),
          caixa(x + 122, y + 82, 34, 36, "#3b424d", "#c9ced6", 2), texto(x + 139, y + 104, "R015", "p w c"),
          texto(x + 102, y + 58, nome, "p w c")]
    for i, p in enumerate(("VIN−", "VBUS", "VIN+")):
        py = y + 60 + 40 * i
        pinos[p] = (x + 206, py)
        o += [circulo(x + 200, py, 11, "#dfe3e8", "#8b929c", 2),
              f'<path d="M{x + 194} {py + 6}L{x + 206} {py - 6}" stroke="#5b626c" stroke-width="3"/>',
              texto(x + 166, py + 4.5, p, "p w e") if p != "VBUS" else ""]
    if ponte:
        a, b = pinos["VIN−"], pinos["VBUS"]
        o.append(fio([a, (x + 240, a[1]), (x + 240, b[1]), b], ponte, 3))
    return o, pinos


# ── ESP32-S3 DevKitC-1 (44 pinos), com a USB para cima ─────────────────────
S3_DIREITA = ("GND", "5V", 14, 13, 12, 11, 10, 9, 46, 3, 8, 18, 17, 16, 15, 7, 6, 5, 4, "RST", "3V3", "3V3 ")
S3_ESQUERDA = ("GND ", "GND  ", 19, 20, 21, 47, 48, 45, 0, 35, 36, 37, 38, 39, 40, 41, 42, 2, 1, "RX", "TX", "GND   ")


def esp32s3(x, y, usados=(), passo=30):
    """`usados` = {gpio: rótulo}: pinos acesos no desenho. 200 x 22 pinos."""
    h = passo * 22 + 40
    o = [caixa(x, y, 200, h, "#20242b", "#0d1015", 8),
         caixa(x + 36, y - 10, 44, 34, "#c5cad1", "#7b828c", 5), texto(x + 58, y + 11, "USB", "p c"),
         caixa(x + 120, y - 10, 44, 34, "#c5cad1", "#7b828c", 5), texto(x + 142, y + 11, "UART", "p c"),
         caixa(x + 58, y + h - 190, 84, 120, "#b9bfc8", "#7b828c", 4),
         texto(x + 100, y + h - 136, "ESP32-S3", "p c"), texto(x + 100, y + h - 118, "N16R8", "p c"),
         texto(x + 100, y + h - 40, "(antena)", "p w c")]
    pinos = {}
    for lado, nomes in ((1, S3_DIREITA), (-1, S3_ESQUERDA)):
        for i, n in enumerate(nomes):
            px, py = (x + 188 if lado == 1 else x + 12), y + 45 + passo * i
            pinos[n] = (px, py)
            aceso = n in usados or n in ("GND", "3V3 ")
            o.append(ilha(px, py, 8 if aceso else 6))
            cor = "w" if aceso else ""
            op = "" if aceso else ' opacity=".45"'
            t = texto(px - 13 * lado, py + 4.5, str(n).strip(), f"p {cor} w {'e' if lado == 1 else ''}")
            o.append(f"<g{op}>{t}</g>")
    return o, pinos


# ── Telas (a ordem dos pinos varia entre fabricantes) ──────────────────────
def tela(x, y, tipo):
    nomes = ("GND", "VCC", "SCL", "SDA") if tipo == "oled" else ("GND", "VCC", "SCL", "SDA", "RES", "DC", "CS", "BLK")
    w, h = (240, 130) if tipo == "oled" else (260, 230)
    o = [caixa(x, y, w, h, "#1d3f73", "#10264a", 6), caixa(x + 62, y + 14, w - 76, h - 28, "#05070a", "#475569", 3)]
    pinos = {}
    for i, n in enumerate(nomes):
        py = y + h / 2 + 26 * (i - (len(nomes) - 1) / 2)
        pinos[n] = (x + 12, py)
        o += [ilha(x + 12, py, 7), texto(x + 24, py + 4.5, n, "p w")]
    cx = x + 62 + (w - 76) / 2
    cores = ("#5aa2f2", "#ef7b48", "#35b98a")
    passo = 30 if tipo == "oled" else 56
    for i, (n, ma) in enumerate((("Painel", "812"), ("Bater.", "706"), ("Recep.", "98"))):
        yy = y + (42 if tipo == "oled" else 58) + passo * i
        cor = "#dbeafe" if tipo == "oled" else cores[i]
        o += [f'<text x="{x + 74}" y="{yy}" style="fill:{cor};font-size:{13 if tipo == "oled" else 17}px">{n}</text>',
              f'<text x="{x + w - 24}" y="{yy}" class="e" style="fill:#fff;font-size:{14 if tipo == "oled" else 22}px">{ma} mA</text>']
    nome = 'Tela OLED 0,96" SSD1306 (I²C)' if tipo == "oled" else 'Display TFT 2,0" ST7789V (SPI)'
    o.append(texto(x + w / 2, y + h + 20, nome, "t c"))
    return o, pinos


def equipamento(x, y, w, h, titulo, linhas=(), cor="#eef3fb"):
    o = [caixa(x, y, w, h, cor)]
    base = y + h / 2 - 9 * len(linhas) + 5
    o.append(texto(x + w / 2, base, titulo, "t c"))
    o += [texto(x + w / 2, base + 19 * (i + 1), s, "m c") for i, s in enumerate(linhas)]
    return o


def resistor(x, y, valor, vertical=False):
    """Resistor de 50 px centrado em (x, y)."""
    w, h = (16, 50) if vertical else (50, 16)
    r = caixa(x - w / 2, y - h / 2, w, h, "#f2e3c0", "#6b5b33", 3)
    return r + (texto(x + 14, y + 5, valor, "m") if vertical else texto(x, y - 14, valor, "m c"))


def fusivel(x, y):
    return (caixa(x - 27, y - 11, 54, 22, "#fff", PRETO, 5)
            + f'<path d="M{x - 27} {y}H{x + 27}" stroke="{VERMELHO}" stroke-width="2"/>'
            + texto(x, y - 18, "fusível 3 A", "m c"))


def salvar(caminho, titulo, w, h, corpo, sub=""):
    topo = [f'<rect width="{w}" height="{h}" rx="14" fill="#fff"/>', texto(40, 46, titulo, "h")]
    if sub:
        topo.append(texto(40, 72, sub, "m"))
    caminho.write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" role="img">'
        f"<title>{titulo}</title>\n{ESTILO}\n" + "\n".join(topo + [e for e in corpo if e]) + "\n</svg>\n",
        encoding="utf-8", newline="\n")
