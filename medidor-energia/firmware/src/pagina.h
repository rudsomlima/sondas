// Página do próprio medidor (http://medidor.local): só leitura, funciona sem o
// site. Os números vêm de /dados.json.
#pragma once
#include <Arduino.h>

static const char PAGINA_HTML[] PROGMEM = R"HTML(<!doctype html>
<html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Medidor de energia</title>
<style>
body{font:16px system-ui,sans-serif;background:#0b0e13;color:#e5e7eb;margin:0 auto;max-width:640px;padding:16px}
.c{border-left:6px solid;background:#151a22;border-radius:6px;padding:12px 16px;margin:12px 0;display:flex;flex-wrap:wrap;gap:4px 24px;align-items:baseline}
.c b{flex:1 0 7em}.g{font-size:30px}small,#e{color:#9ca3af}
</style>
<h1>Medidor de energia</h1><div id="d"></div><p id="e">Lendo…</p>
<script>
const cor=['#3987e5','#d95926','#199e70'],n=(x,c)=>x.toLocaleString('pt-BR',{minimumFractionDigits:c,maximumFractionDigits:c});
async function ler(){
  try{
    const r=await(await fetch('/dados.json')).json();
    d.innerHTML=r.canais.map((k,i)=>`<div class="c" style="border-color:${cor[i]}"><b>${k.nome}</b>`+
      (k.medido?`<span class="g">${n(k.mA,1)} <small>mA</small></span><span>${n(k.V,2)} V</span><small>${n(k.mAh,1)} mAh desde que ligou</small>`:'<small>não medido</small>')+'</div>').join('');
    e.textContent=`Sensor ${r.sensor} · ${r.medindo?'medindo':'medição desligada'} · fila ${r.fila_s} s · leituras perdidas ${r.perdidos} · erros do sensor ${r.erros_i2c}`;
  }catch{e.textContent='Medidor sem resposta'}
}
ler();setInterval(ler,2000)
</script></html>)HTML";
