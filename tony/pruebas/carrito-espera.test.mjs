import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const html = await readFile(new URL('../_privado/tienda.html', import.meta.url), 'utf8');
const js = html.split('<script>').find(s => s.includes('function esperarPagos()')).split('</script>')[0];
const pausa = {ok:true, modo:'real', solo_mexico:false, moneda:'mxn', productos:[],
  cobertura_definida:true, pago_motivo:'live_bloqueada', compra_disponible:false, pago_disponible:false};
const listo = {...pausa, pago_motivo:null, compra_disponible:true, pago_disponible:true};
const linea = {variante:'playera-tony-m', cantidad:1};

async function cargar(inicio) {
  const ui = {}, eventos = {}, llamadas = [];
  let timer, config = {merch:'abierta', venta:false}, catalogo = inicio, problemas = [];
  const document = {
    getElementById: id => ui[id] ??= {addEventListener(){}, removeAttribute(){}, setAttribute(){}, querySelectorAll:()=>[]},
    addEventListener:(nombre,fn)=>{eventos[nombre]=fn;},
    removeEventListener:nombre=>{delete eventos[nombre];}, querySelectorAll:()=>[]
  };
  runInNewContext(js, {
    document, window:{}, AbortController, localStorage:{getItem:()=>JSON.stringify([linea])},
    setTimeout: fn=>{timer=fn;}, clearTimeout:()=>{timer=null;},
    fetch: async (url, opciones) => {
      llamadas.push(url);
      if (url.endsWith('cotizar')) assert.deepEqual(JSON.parse(opciones.body).lineas, [linea]);
      const d = url === '/api/config' ? config : url.endsWith('catalogo') ? catalogo :
        {lineas:[], problemas, moneda:'mxn', subtotal_centavos:69900, envio_centavos:10000, total_centavos:79900};
      return {ok:true, json:async()=>d};
    },
  });
  await new Promise(r=>setImmediate(r));
  return {ui, llamadas, hayTimer:()=>Boolean(timer), async consultar(d, venta = true, errores = []) {
    catalogo = d; config.venta = venta; problemas = errores;
    const fn = timer; timer = null; await fn();
  }};
}

test('el carrito espera al servidor y al catálogo de México, vuelve a cotizar y nunca envía el pedido', async () => {
  const {ui, llamadas, consultar, hayTimer} = await cargar(pausa);
  assert.equal(ui.pagar.disabled, true);
  await consultar(listo, false);
  assert.equal(ui.pagar.disabled, true);
  for (const d of [pausa, {...listo, solo_mexico:true}, {...listo, modo:'prueba'}, {...listo,vista_previa:true}]) {
    await consultar(d);
    assert.equal(ui.pagar.disabled, true);
  }
  await consultar(listo);
  assert.equal(ui.pagar.disabled, false);
  assert.equal(ui.pagar.textContent, 'Continuar al pago');
  assert.match(ui.carritoCuerpo.innerHTML, /799 MXN/);
  assert.equal(llamadas.filter(u=>u.endsWith('cotizar')).length, 2);
  assert.equal(llamadas.some(u=>u.endsWith('pedido')), false);
  assert.equal(hayTimer(), false);
});

test('respeta las restricciones por país y por falta de existencias al volver a cotizar', async () => {
  const fuera = await cargar({...pausa, solo_mexico:true});
  assert.equal(fuera.hayTimer(), false);
  assert.equal(fuera.ui.pagar.disabled, true);
  const mx = await cargar(pausa);
  await mx.consultar(listo, true, ['agotado']);
  assert.equal(mx.ui.pagar.disabled, true);
});
