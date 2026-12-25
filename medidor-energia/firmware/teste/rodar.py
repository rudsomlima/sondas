"""Testes que rodam no computador, sem a placa.  Uso: python rodar.py

Precisa de g++ e, para conferir o decodificador do site, de Node 22.18 ou mais novo.
"""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parents[1]
GXX = ["g++", "-std=c++11", "-O2", "-Wall"] + (["-mno-ms-bitfields"] if sys.platform == "win32" else [])


def rodar(*cmd):
    subprocess.run([str(c) for c in cmd], check=True, cwd=AQUI)


with tempfile.TemporaryDirectory() as t:
    t = Path(t)
    rodar(*GXX, "ina228_teste.cpp", "-o", t / "ina228.exe")
    rodar(t / "ina228.exe")
    rodar(*GXX, "codec_teste.cpp", "-o", t / "codec.exe")
    rodar(t / "codec.exe", t / "blocos.bin", t / "esperado.csv")
    if shutil.which("node"):
        rodar("node", "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "decodificar.mjs", t / "blocos.bin", t / "esperado.csv")
    else:
        print("sem Node: o decodificador do site NÃO foi conferido")
rodar(sys.executable, RAIZ / "hardware/gerar.py", "--conferir")
print("tudo certo")
