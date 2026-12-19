import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { correoSuscripcion } from '../api/_lib/plantillas.js';
import { merchAbierta, exigirTienda } from '../api/_lib/seguridad.js';

const js = await readFile(new URL('../drop.js', import.meta.url), 'utf8');
const drop = '2026-12-19T01:00:00.000Z';
const listo = { drop, ahora: drop, venta: true, merch: 'abierta' };
const vaciar = () => new Promise(resolve => setImmediate(resolve));

async function pagina(respuestas, API = '') {
  const numeros = ['d','h','m','s'].map(k => ({dataset: {k}}));
  const ui = {
    lista: {}, comprar: {hidden: true, removeAttribute(k) { delete this[k]; }},
    explorar: {hidden: true, removeAttribute(k) { delete this[k]; }},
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

test('permite armar el carrito solo con el catálogo abierto después del drop y espera la venta confirmada', async () => {
  const pausa = {...listo, venta: false};
  const {ui, tick} = await pagina([
    {...pausa, ahora:'2026-12-19T00:59:59Z'}, {...pausa, merch:'cerrada'}, pausa, null, pausa, listo
  ]);
  assert.equal(ui.explorar.href, undefined);
  await tick(1000);
  assert.equal(ui.explorar.href, undefined);
  await tick(30000);
  assert.equal(ui.explorar.href, '/merch');
  assert.equal(ui.comprar.hidden, true);
  assert.match(ui.cdFecha.textContent, /mientras activamos los pagos/);
  await tick(30000);
  assert.equal(ui.explorar.href, undefined);
  await tick(30000);
  assert.equal(ui.explorar.hidden, false);
  await tick(30000);
  assert.equal(ui.explorar.hidden, true);
  assert.equal(ui.comprar.href, '/merch');
});

test('la confirmación anuncia el drop solo mientras la fecha sea futura, también al reintentar', t => {
  const original = process.env.DROP_AT;
  t.after(() => { if (original === undefined) delete process.env.DROP_AT; else process.env.DROP_AT = original; });
  process.env.DROP_AT = drop;
  const alta = {email: 'registro@prueba.test'};
  const antes = correoSuscripcion(alta, Date.parse(drop) - 1);
  for (const texto of ['Próximo drop', '18 dic', 'viernes · 7:00 PM', 'Hora de la Ciudad de México · 2026',
    'Ver la cuenta regresiva', 'El próximo drop llega el viernes 18 de diciembre a las 7:00 PM, hora CDMX']) {
    assert.ok(antes.html.includes(texto), texto);
  }
  assert.match(antes.texto, /Próximo drop: viernes 18 de diciembre de 2026, 7:00 PM \(hora de la Ciudad de México\)/);
  for (const ms of [0, 900000]) {
    const m = correoSuscripcion(alta, Date.parse(drop) + ms);
    for (const v of [m.html, m.texto]) {
      assert.match(v, /Visitar el sitio/);
      assert.doesNotMatch(v, /próximo drop|cuenta regresiva|18 dic|7:00 PM/i);
    }
  }
});
