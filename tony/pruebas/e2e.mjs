// Prueba de extremo a extremo contra una base local, con Resend y Stripe simulados (nada sale a internet).
// Uso: DATABASE_URL=postgres://…/tony node pruebas/e2e.mjs
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import pg from 'pg';

const DB = process.env.DATABASE_URL;
const PUERTO = 5330, P_RESEND = 5331, P_STRIPE = 5332;
const BASE = `http://localhost:${PUERTO}`;
const ORIGEN = BASE;
const WHSEC = 'whsec_prueba_local';
const PREVIEW = 'clave-preview-local';

/* ---------- simuladores ---------- */
const resend = { llamadas: [], fallar: false };
http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const cuerpo = JSON.parse(b || '{}');
  resend.llamadas.push({ idem: req.headers['idempotency-key'], auth: req.headers.authorization, para: cuerpo.to?.[0], asunto: cuerpo.subject, de: cuerpo.from });
  if (resend.fallar) { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"message":"caída simulada"}'); return; }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'em_' + resend.llamadas.length }));
}).listen(P_RESEND);

const stripe = { sesiones: [], fallar: false };
http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const f = new URLSearchParams(b);
  stripe.sesiones.push({ ruta: req.url, idem: req.headers['idempotency-key'], f });
  if (stripe.fallar) { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"error":{"message":"caída"}}'); return; }
  const id = 'cs_test_' + stripe.sesiones.length;
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id, url: 'https://checkout.stripe.test/' + id }));
}).listen(P_STRIPE);

/* ---------- base limpia ---------- */
const db = new pg.Client({ connectionString: DB });
await db.connect();
await db.query(`truncate suscriptores, limites, eventos_pasarela, pedido_lineas, pedidos restart identity cascade`);
await db.query(`update variantes set stock = null`);

/* ---------- servidor ---------- */
const env = {
  ...process.env, PORT: String(PUERTO), DATABASE_URL: DB,
  HASH_SAL: 'sal-local', PREVIEW_KEY: PREVIEW, CRON_SECRET: 'cron-local', ADMIN_KEY: 'admin-local',
  DROP_AT: '2026-12-13T00:00:00-06:00', MERCH_ESTADO: 'cerrada',
  CORREO_ACTIVO: '1', CORREO_REMITENTE: 'Tony Aguirre <compra@tonyaguirre.com.mx>', CORREO_SOLO_A: 'a@prueba.test,b@prueba.test',
  RESEND_API_KEY: 're_local', RESEND_API_BASE: `http://localhost:${P_RESEND}`,
  STRIPE_SECRET_KEY: 'sk_test_local', STRIPE_API_BASE: `http://localhost:${P_STRIPE}`, STRIPE_WEBHOOK_SECRET: WHSEC,
  SITIO_URL: BASE,
};
const srv = spawn(process.execPath, ['scripts/servidor-local.mjs'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise(ok => srv.stdout.on('data', d => String(d).includes('Tony local') && ok()));

let n = 0;
const ok = (nombre) => console.log(`  ✓ ${++n}. ${nombre}`);
const pedir = (ruta, { metodo = 'GET', cuerpo, cookie, origen = ORIGEN, ip, cab = {} } = {}) => fetch(BASE + ruta, {
  method: metodo, redirect: 'manual',
  headers: { ...(cuerpo ? { 'content-type': 'application/json' } : {}), ...(origen ? { origin: origen } : {}), ...(cookie ? { cookie } : {}), ...(ip ? { 'x-forwarded-for': ip } : {}), ...cab },
  body: cuerpo ? JSON.stringify(cuerpo) : undefined,
});
const jsonDe = async r => ({ r, d: await r.json() });
const firmar = (cuerpo, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${crypto.createHmac('sha256', WHSEC).update(`${t}.${cuerpo}`).digest('hex')}`;
const webhook = async (evento, firma) => { const c = JSON.stringify(evento); return jsonDe(await fetch(BASE + '/api/pagos/stripe', { method: 'POST', headers: { 'stripe-signature': firma ?? firmar(c) }, body: c })); };

try {
  console.log('Landing y lista de espera');
  {
    const { d } = await jsonDe(await pedir('/api/config'));
    assert.equal(d.drop, '2026-12-13T06:00:00.000Z'); assert.equal(d.merch, 'cerrada'); ok('config: drop 13 dic 00:00 CDMX y merch cerrada');
  }
  {
    const r = await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: 'a@prueba.test' }, origen: null });
    assert.equal(r.status, 403); ok('alta sin Origin → 403');
    const r2 = await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: 'a@prueba.test' }, origen: 'https://malo.example' });
    assert.equal(r2.status, 403); ok('alta desde origen ajeno → 403');
  }
  {
    const { r, d } = await jsonDe(await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: 'no-es-correo' }, ip: '10.0.0.1' }));
    assert.equal(r.status, 422); assert.equal(d.error, 'email_invalido'); ok('correo inválido → 422');
  }
  {
    const { r, d } = await jsonDe(await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: 'a@prueba.test' }, ip: '10.0.0.1' }));
    assert.equal(r.status, 201); assert.equal(d.estado, 'nuevo'); assert.equal(d.correo, 'enviado');
    assert.equal(resend.llamadas.length, 1); assert.equal(resend.llamadas[0].de, 'Tony Aguirre <compra@tonyaguirre.com.mx>');
    const s = (await db.query(`select correo_estado, correo_intentos from suscriptores where email_norm = 'a@prueba.test'`)).rows[0];
    assert.deepEqual(s, { correo_estado: 'enviado', correo_intentos: 1 }); ok('alta nueva guardada en servidor + confirmación enviada una vez');
  }
  {
    const { r, d } = await jsonDe(await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: '  A@Prueba.TEST ' }, ip: '10.0.0.2' }));
    assert.equal(r.status, 200); assert.equal(d.estado, 'existente'); assert.equal(resend.llamadas.length, 1); ok('duplicado (mayúsculas/espacios) → existente, sin segundo correo');
  }
  {
    const { d } = await jsonDe(await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: 'tercero@ejemplo.com' }, ip: '10.0.0.3' }));
    assert.equal(d.correo, 'no_enviado'); assert.equal(resend.llamadas.length, 1);
    const s = (await db.query(`select correo_estado from suscriptores where email_norm = 'tercero@ejemplo.com'`)).rows[0];
    assert.equal(s.correo_estado, 'pendiente'); ok('correo fuera de CORREO_SOLO_A: se guarda, no se envía, queda pendiente');
  }
  {
    const { r } = await jsonDe(await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: 'bot@ejemplo.com', sitio: 'http://spam' }, ip: '10.0.0.4' }));
    assert.equal(r.status, 201);
    assert.equal((await db.query(`select count(*)::int c from suscriptores where email_norm = 'bot@ejemplo.com'`)).rows[0].c, 0); ok('campo trampa: responde igual pero no guarda');
  }
  {
    resend.fallar = true;
    const { d } = await jsonDe(await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: 'b@prueba.test' }, ip: '10.0.0.5' }));
    assert.equal(d.estado, 'nuevo'); assert.equal(d.correo, 'fallido');
    const s = (await db.query(`select id, correo_estado, correo_error from suscriptores where email_norm = 'b@prueba.test'`)).rows[0];
    assert.equal(s.correo_estado, 'fallido'); assert.match(s.correo_error, /resend 500/);
    resend.fallar = false;
    assert.equal((await pedir('/api/cron/reintentos')).status, 401);
    const { d: c } = await jsonDe(await pedir('/api/cron/reintentos', { cab: { authorization: 'Bearer cron-local' } }));
    assert.equal(c.suscriptores.enviado, 1);
    const llamadasB = resend.llamadas.filter(l => l.para === 'b@prueba.test');
    assert.equal(llamadasB.length, 2); assert.equal(llamadasB[0].idem, llamadasB[1].idem);
    const { d: c2 } = await jsonDe(await pedir('/api/cron/reintentos', { cab: { authorization: 'Bearer cron-local' } }));
    assert.deepEqual(c2.suscriptores, {}); ok('envío fallido: alta persiste, cron reintenta con la misma clave de idempotencia y no repite');
  }
  {
    let ultimo;
    for (let i = 0; i < 9; i++) ultimo = await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: `flood${i}@ejemplo.com` }, ip: '10.9.9.9' });
    assert.equal(ultimo.status, 429); ok('límite por IP: el 9.º intento en 10 min → 429');
  }

  console.log('Merch cerrada');
  {
    const aviso = await (await pedir('/merch')).text();
    assert.match(aviso, /La tienda todavía no abre/); assert.doesNotMatch(aviso, /Continuar al pago/); ok('/merch sin acceso → aviso público');
    const conMala = await pedir('/merch?acceso=incorrecta');
    assert.equal(conMala.status, 200); assert.equal(conMala.headers.get('set-cookie'), null); ok('clave de vista previa incorrecta → aviso, sin cookie');
    for (const ruta of ['/merch.html', '/tienda', '/pedido']) assert.match(await (await pedir(ruta)).text(), /La tienda todavía no abre/);
    ok('/merch.html, /tienda y /pedido también sirven el aviso');
    for (const ruta of ['/_privado/tienda.html', '/_privado/pedido.html', '/api/_lib/db.js', '/package.json', '/db/esquema.sql', '/scripts/migrar.mjs', '/vercel.json']) {
      assert.equal((await pedir(ruta)).status, 404, ruta);
    }
    ok('archivos privados, código interno y configuración → 404');
    for (const [ruta, m] of [['/api/tienda/catalogo', 'GET'], ['/api/tienda/cotizar', 'POST'], ['/api/tienda/pedido', 'POST'], ['/api/tienda/pedido?f=TA-AAAAAA&t=x', 'GET']]) {
      const r = await pedir(ruta, { metodo: m, cuerpo: m === 'POST' ? { lineas: [] } : undefined });
      assert.equal(r.status, 403, ruta);
    }
    ok('API de tienda sin vista previa → 403');
  }

  console.log('Vista previa, carrito y pedido');
  const r303 = await pedir(`/merch?acceso=${PREVIEW}`);
  assert.equal(r303.status, 303); assert.equal(r303.headers.get('location'), '/merch');
  const cookie = r303.headers.get('set-cookie').split(';')[0];
  assert.match(r303.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/); ok('acceso correcto → cookie HttpOnly y redirección sin la clave');
  {
    const r = await pedir('/merch', { cookie });
    const t = await r.text();
    assert.match(t, /Continuar al pago/); assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow'); assert.match(r.headers.get('cache-control'), /no-store/);
    ok('con cookie → tienda privada (noindex, no-store)');
  }
  {
    const falsa = cookie.replace(/\.[0-9a-f]+$/, '.' + '0'.repeat(64));
    assert.equal((await pedir('/api/tienda/catalogo', { cookie: falsa })).status, 403); ok('cookie con firma falsa → 403');
  }
  {
    const { d } = await jsonDe(await pedir('/api/tienda/catalogo', { cookie }));
    assert.equal(d.productos.length, 3); assert.equal(d.moneda, 'usd'); assert.equal(d.modo, 'prueba'); assert.equal(d.pago_disponible, true);
    for (const p of d.productos) {
      assert.deepEqual(p.variantes.map(v => v.talla), ['S', 'M', 'L', 'XL']);
      for (const v of p.variantes) { assert.equal(v.precio_centavos, 3500); assert.equal(v.sin_confirmar, true); }
    }
    ok('catálogo: 3 playeras × S/M/L/XL a US$35, existencias marcadas sin confirmar, modo prueba');
  }
  {
    const { d } = await jsonDe(await pedir('/api/tienda/cotizar', { metodo: 'POST', cookie, cuerpo: { lineas: [
      { variante: 'playera-tony-m', cantidad: 2 }, { variante: 'playera-tony-m', cantidad: 1 }, { variante: 'playera-ranger-xl', cantidad: 1 }, { variante: 'playera-tazos-s', cantidad: 2 },
    ] } }));
    assert.equal(d.lineas.length, 3); assert.equal(d.lineas[0].cantidad, 3);
    assert.equal(d.subtotal_centavos, 6 * 3500); assert.equal(d.envio_centavos, 800); assert.equal(d.total_centavos, 6 * 3500 + 800);
    ok('cotización en servidor: líneas por producto+talla, repetidas sumadas, envío US$8 por pedido');
    const { r: r2 } = await jsonDe(await pedir('/api/tienda/cotizar', { metodo: 'POST', cookie, cuerpo: { lineas: [{ variante: 'playera-tony-m', cantidad: 11 }] } }));
    assert.equal(r2.status, 400);
    const { d: d3 } = await jsonDe(await pedir('/api/tienda/cotizar', { metodo: 'POST', cookie, cuerpo: { lineas: [{ variante: 'no-existe', cantidad: 1 }] } }));
    assert.equal(d3.problemas[0].motivo, 'no_disponible'); assert.equal(d3.total_centavos, 0);
    ok('cantidad fuera de rango → 400; variante inexistente → problema y total 0');
  }
  let pedido1;
  const cliente = { nombre: 'Israel Prueba', email: 'a@prueba.test', telefono: '+52 55 1234 5678',
    direccion: { calle: 'Calle 1', colonia: 'Centro', cp: '06000', ciudad: 'CDMX', estado: 'CDMX', pais: 'México' } };
  {
    const { r, d } = await jsonDe(await pedir('/api/tienda/pedido', { metodo: 'POST', cookie, cuerpo: { lineas: [{ variante: 'playera-tony-m', cantidad: 1 }], cliente: { nombre: '', email: 'x' } } }));
    assert.equal(r.status, 422); assert.ok(d.errores.nombre && d.errores.email && d.errores.calle); ok('datos de envío incompletos → 422 por campo');
  }
  {
    const lineas = [{ variante: 'playera-tony-m', cantidad: 2 }, { variante: 'playera-ranger-xl', cantidad: 1 }];
    const { r, d } = await jsonDe(await pedir('/api/tienda/pedido', { metodo: 'POST', cookie, cuerpo: { lineas, cliente } }));
    assert.equal(r.status, 201); assert.match(d.folio, /^TA-[A-Z0-9]{6}$/); assert.match(d.pagar_url, /checkout\.stripe\.test/);
    pedido1 = d;
    const s = stripe.sesiones.at(-1).f;
    assert.equal(s.get('mode'), 'payment'); assert.equal(s.get('line_items[0][price_data][unit_amount]'), '3500');
    assert.equal(s.get('line_items[0][quantity]'), '2'); assert.equal(s.get('line_items[0][price_data][currency]'), 'usd');
    assert.equal(s.get('line_items[0][price_data][product_data][metadata][variante_id]'), 'playera-tony-m');
    assert.equal(s.get('shipping_options[0][shipping_rate_data][fixed_amount][amount]'), '800');
    assert.equal(s.get('metadata[lineas]'), 'playera-tony-m:2,playera-ranger-xl:1');
    assert.match(stripe.sesiones.at(-1).idem, /^checkout-/);
    ok('pedido 201 → sesión de Stripe Checkout con precios del servidor, tallas y cantidades en metadata');
  }
  {
    const { d } = await jsonDe(await pedir(`/api/tienda/pedido?f=${pedido1.folio}&t=${pedido1.token}`, { cookie }));
    assert.equal(d.pedido.estado, 'pendiente_pago'); assert.equal(d.pedido.total_centavos, 3 * 3500 + 800); assert.ok(d.pedido.pagar_url);
    const r = await pedir(`/api/tienda/pedido?f=${pedido1.folio}&t=otro`, { cookie });
    assert.equal(r.status, 404); ok('detalle de pedido con token → pendiente; token incorrecto → 404');
  }

  console.log('Webhook de Stripe');
  const p1 = (await db.query('select * from pedidos where folio = $1', [pedido1.folio])).rows[0];
  const sesion = { id: p1.pasarela_sesion, object: 'checkout.session', payment_status: 'paid', amount_total: p1.total_centavos, currency: 'usd',
    payment_intent: 'pi_test_1', client_reference_id: p1.id, metadata: { pedido_id: p1.id, folio: p1.folio } };
  {
    const ev = { id: 'evt_1', type: 'checkout.session.completed', data: { object: sesion } };
    const { r } = await webhook(ev, 't=1,v1=abc');
    assert.equal(r.status, 400);
    const { r: r2 } = await webhook(ev, firmar(JSON.stringify(ev), Math.floor(Date.now() / 1000) - 3600));
    assert.equal(r2.status, 400); ok('firma inválida o vencida → 400, sin cambios');
    assert.equal((await db.query('select estado from pedidos where id = $1', [p1.id])).rows[0].estado, 'pendiente_pago');
  }
  {
    const antes = resend.llamadas.length;
    const ev = { id: 'evt_2', type: 'checkout.session.completed', data: { object: sesion } };
    const { d } = await webhook(ev);
    assert.equal(d.resultado, 'pagado');
    const p = (await db.query('select estado, pasarela_pago, correo_estado from pedidos where id = $1', [p1.id])).rows[0];
    assert.deepEqual(p, { estado: 'pagado', pasarela_pago: 'pi_test_1', correo_estado: 'enviado' });
    assert.equal(resend.llamadas.length, antes + 1); assert.match(resend.llamadas.at(-1).asunto, /Pago recibido/);
    const { d: d2 } = await webhook(ev);
    assert.equal(d2.resultado, 'duplicado');
    const { d: d3 } = await webhook({ ...ev, id: 'evt_3' });
    assert.equal(d3.resultado, 'ya_pagado'); assert.equal(resend.llamadas.length, antes + 1);
    ok('pago confirmado SOLO por webhook firmado; reenvío del mismo evento y evento repetido no duplican estado ni correo');
  }
  {
    const { d } = await jsonDe(await pedir(`/api/tienda/pedido?f=${pedido1.folio}&t=${pedido1.token}`, { cookie }));
    assert.equal(d.pedido.estado, 'pagado'); assert.equal(d.pedido.pagar_url, null); ok('detalle muestra Pagado');
  }

  console.log('Existencias confirmadas y vencimiento');
  {
    await db.query(`update variantes set stock = 1 where id = 'playera-tazos-s'`);
    const { r, d } = await jsonDe(await pedir('/api/tienda/pedido', { metodo: 'POST', cookie, cuerpo: { lineas: [{ variante: 'playera-tazos-s', cantidad: 2 }], cliente } }));
    assert.equal(r.status, 409); assert.equal(d.problemas[0].motivo, 'stock_insuficiente');
    const { d: ok1 } = await jsonDe(await pedir('/api/tienda/pedido', { metodo: 'POST', cookie, cuerpo: { lineas: [{ variante: 'playera-tazos-s', cantidad: 1 }], cliente } }));
    assert.equal((await db.query(`select stock from variantes where id = 'playera-tazos-s'`)).rows[0].stock, 0);
    const { r: r3 } = await jsonDe(await pedir('/api/tienda/pedido', { metodo: 'POST', cookie, cuerpo: { lineas: [{ variante: 'playera-tazos-s', cantidad: 1 }], cliente } }));
    assert.equal(r3.status, 409);
    const p2 = (await db.query('select * from pedidos where folio = $1', [ok1.folio])).rows[0];
    const { d: dx } = await webhook({ id: 'evt_4', type: 'checkout.session.expired', data: { object: { id: p2.pasarela_sesion, metadata: { pedido_id: p2.id } } } });
    assert.equal(dx.resultado, 'liberado');
    assert.equal((await db.query(`select stock from variantes where id = 'playera-tazos-s'`)).rows[0].stock, 1);
    assert.equal((await db.query('select estado from pedidos where id = $1', [p2.id])).rows[0].estado, 'expirado');
    ok('reserva atómica: sin piezas → 409; sesión vencida devuelve existencias y marca Vencido');
  }
  {
    stripe.fallar = true;
    const { r } = await jsonDe(await pedir('/api/tienda/pedido', { metodo: 'POST', cookie, cuerpo: { lineas: [{ variante: 'playera-tazos-s', cantidad: 1 }], cliente } }));
    stripe.fallar = false;
    assert.equal(r.status, 502);
    assert.equal((await db.query(`select stock from variantes where id = 'playera-tazos-s'`)).rows[0].stock, 1);
    ok('falla de Stripe al crear sesión → 502, pedido cancelado y existencias devueltas');
  }
  {
    const r = await pedir('/api/admin/suscriptores', { cab: { authorization: 'Bearer admin-local' } });
    const csv = await r.text();
    assert.match(csv, /a@prueba\.test/); assert.equal((await pedir('/api/admin/suscriptores')).status, 401); ok('exportación CSV protegida por ADMIN_KEY');
  }
  console.log(`\nTodo bien: ${n} comprobaciones.`);
} catch (e) {
  console.error('\nFALLÓ:', e);
  process.exitCode = 1;
} finally {
  srv.kill(); await db.end(); process.exit(process.exitCode || 0);
}
