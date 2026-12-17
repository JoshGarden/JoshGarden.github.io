import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { merchAbierta, exigirTienda } from '../api/_lib/seguridad.js';

const js = await readFile(new URL('../drop.js', import.meta.url), 'utf8');
const drop = '2026-12-19T01:00:00.000Z';
const listo = { drop, ahora: drop, venta: true, merch: 'abierta' };
const vaciar = () => new Promise(resolve => setImmediate(resolve));

async function pagina(respuestas, API = '') {
  const numeros = ['d','h','m','s'].map(k => ({dataset: {k}}));
  const ui = {
    lista: {}, comprar: {hidden: true, removeAttribute(k) { delete this[k]; }},
    countdown: {querySelectorAll: () => numeros}, cdFecha: {}, cdKicker: {}, numeros
  };
  let ms = 0, fn, demora;
  runInNewContext(js, {
    document: {getElementById: k => ui[k], addEventListener() {}},
    window: {addEventListener() {}}, API,
    performance: {now: () => ms},
    setTimeout: (cb, t) => { fn = cb; demora = t; },
    clearTimeout: () => { fn = null; },
    fetch: async () => {
      const r = respuestas.shift();
      return { ok: !!r, json: async () => r };
    },
  });
  await vaciar();
  return { ui, async tick(t) { assert.equal(demora, t); ms += t; await fn(); await vaciar(); } };
}

test('la tienda rechaza accesos directos antes del drop o con fecha inválida aunque el interruptor esté activo', t => {
  const prev = { ...process.env };
  t.after(() => { process.env = prev; });
  process.env.MERCH_ESTADO = 'abierta';
  for (const v of ['2100-12-01T01:00:00Z', 'fecha inválida']) {
    process.env.DROP_AT = v;
    assert.equal(merchAbierta(), false);
    assert.throws(() => exigirTienda(new Request('https://tonyaguirre.com.mx/merch')), /todavía no abre/);
  }
  process.env.DROP_AT = '2000-12-01T01:00:00Z';
  assert.equal(merchAbierta(), true);
});

test('al llegar a cero se vuelve a consultar al servidor antes de mostrar la tienda', async () => {
  const {ui, tick} = await pagina([
    { ...listo, ahora: '2026-12-19T00:59:59Z' },
    { ...listo, merch: 'cerrada' },
    { ...listo, venta: false }, null, listo
  ]);
  assert.equal(ui.comprar.hidden, true);
  assert.equal(ui.numeros[3].textContent, '01');
  assert.match(ui.cdFecha.textContent, /viernes 18 de diciembre.*7:00 PM.*CDMX/i);
  for (const t of [1000, 30000, 30000]) {
    await tick(t);
    assert.equal(ui.comprar.href, undefined);
    assert.equal(ui.lista.hidden, false);
  }
  await tick(30000);
  assert.equal(ui.lista.hidden, true);
  assert.equal(ui.comprar.href, '/merch');
  assert.equal(ui.comprar.hidden, false);
});

test('la copia en GitHub lleva al dominio de la tienda únicamente con venta habilitada', async () => {
  const {ui} = await pagina([listo], 'https://tony-aguirre.vercel.app');
  assert.equal(ui.comprar.href, 'https://tonyaguirre.com.mx/merch');
});
