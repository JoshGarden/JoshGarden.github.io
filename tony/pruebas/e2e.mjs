// Prueba de extremo a extremo con Stripe y Resend simulados (nada sale a internet).
// SOLO contra una base Postgres local dedicada: host loopback y nombre «tony_pruebas…».
// Uso: DATABASE_URL=postgres://usuario:clave@localhost:PUERTO/tony_pruebas node pruebas/e2e.mjs

/* ---------- barrera: se evalúa ANTES de conectar a nada o abrir puertos ---------- */
const DB = process.env.DATABASE_URL || '';
function rechazo() {
  let u;
  try { u = new URL(DB); } catch { return 'DATABASE_URL vacía o inválida'; }
  if (!['postgres:', 'postgresql:'].includes(u.protocol)) return `protocolo ${u.protocol} no es postgres`;
  if (!['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return `el host «${u.hostname}» no es local`;
  if (!/^\/tony_pruebas(_[a-z0-9_]+)?$/.test(u.pathname)) return `la base «${u.pathname.slice(1)}» no es de pruebas (debe llamarse tony_pruebas…)`;
  if (/[?&](host|hostaddr)=/i.test(u.search)) return 'la URL redirige el host por parámetros';
  return null;
}
const motivo = rechazo();
if (motivo) {
  console.error(`Prueba rechazada: ${motivo}. Esta suite BORRA tablas; solo corre contra un Postgres local llamado tony_pruebas.`);
  process.exit(2);
}

const { default: http } = await import('node:http');
const { default: crypto } = await import('node:crypto');
const { spawn } = await import('node:child_process');
const { readFile } = await import('node:fs/promises');
const { default: assert } = await import('node:assert/strict');
const { default: pg } = await import('pg');

const P_PRUEBA = 5330, P_RESEND = 5331, P_STRIPE = 5332, P_REAL = 5333, P_CERO = 5334;
const BASE = `http://localhost:${P_PRUEBA}`, BASE_REAL = `http://localhost:${P_REAL}`;
const WHSEC = 'whsec_prueba_local';
const PREVIEW = 'clave-preview-local';

/* ---------- simuladores ---------- */
const resend = { llamadas: [], fallar: false };
const srvResend = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const cuerpo = JSON.parse(b || '{}');
  resend.llamadas.push({ idem: req.headers['idempotency-key'], para: cuerpo.to?.[0], asunto: cuerpo.subject, de: cuerpo.from, html: cuerpo.html, texto: cuerpo.text, responder: cuerpo.reply_to });
  if (resend.fallar) { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"message":"caída simulada"}'); return; }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'em_' + resend.llamadas.length }));
}).listen(P_RESEND);

const stripe = { sesiones: [], fallar: false, estados: {} };
const srvStripe = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const enviar = (s, d) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(d)); };
  const m = req.url.match(/^\/v1\/checkout\/sessions\/([^/?]+)$/);
  if (req.method === 'GET' && m) {
    const id = decodeURIComponent(m[1]);
    return enviar(200, { id, object: 'checkout.session', status: 'open', payment_status: 'unpaid', livemode: false, ...stripe.estados[id] });
  }
  const f = new URLSearchParams(b);
  stripe.sesiones.push({ ruta: req.url, idem: req.headers['idempotency-key'], clave: req.headers.authorization, f });
  if (stripe.fallar) return enviar(500, { error: { message: 'caída' } });
  const id = 'cs_test_' + stripe.sesiones.length;
  enviar(200, { id, url: 'https://checkout.stripe.test/' + id });
}).listen(P_STRIPE);

/* ---------- base limpia ---------- */
const db = new pg.Client({ connectionString: DB });
await db.connect();
await db.query(`truncate suscriptores, limites, eventos_pasarela, pedido_lineas, pedidos restart identity cascade`);
await db.query(`update variantes set stock = null`);
await db.query(`update ajustes set valor = valor || '{"paises_envio": null}'::jsonb where clave = 'tienda'`);
const cobertura = v => db.query(`update ajustes set valor = jsonb_set(valor, '{paises_envio}', $1::jsonb) where clave = 'tienda'`, [JSON.stringify(v)]);
const stockDe = async id => (await db.query('select stock from variantes where id = $1', [id])).rows[0].stock;
const pedidoDe = async folio => (await db.query('select * from pedidos where folio = $1', [folio])).rows[0];

/* ---------- servidores: uno en modo prueba (sk_test) y otro en modo real (live simulado) ---------- */
const envBase = {
  ...process.env, DATABASE_URL: DB,
  HASH_SAL: 'sal-local', PREVIEW_KEY: PREVIEW, CRON_SECRET: 'cron-local', ADMIN_KEY: 'admin-local',
  DROP_AT: '2026-12-18T19:00:00-06:00', MERCH_ESTADO: 'cerrada',
  CORREO_ACTIVO: '1', CORREO_REMITENTE: 'Tony Aguirre <compra@tonyaguirre.com.mx>', CORREO_SOLO_A: 'a@prueba.test,b@prueba.test,hola@tonyaguirre.com.mx,nadie@tonyaguirre.com.mx', CORREO_RESPONDER_A: 'compra@tonyaguirre.com.mx',
  RESEND_API_KEY: 're_local', RESEND_API_BASE: `http://localhost:${P_RESEND}`,
  STRIPE_API_BASE: `http://localhost:${P_STRIPE}`, STRIPE_WEBHOOK_SECRET: WHSEC,
};
function arrancar(puerto, extra) {
  const p = spawn(process.execPath, ['scripts/servidor-local.mjs'], {
    env: { ...envBase, PORT: String(puerto), SITIO_URL: `http://localhost:${puerto}`, ...extra }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  return new Promise(ok => p.stdout.on('data', d => String(d).includes('Tony local') && ok(p)));
}
const srv = await arrancar(P_PRUEBA, { STRIPE_SECRET_KEY: 'sk_test_local' });
const srvReal = await arrancar(P_REAL, { STRIPE_SECRET_KEY: 'sk_live_simulada', PAGOS_REALES: '1' });

let n = 0, ipN = 0;
const ok = nombre => console.log(`  ✓ ${++n}. ${nombre}`);
const pedir = (ruta, { metodo = 'GET', cuerpo, cookie, origen, ip, cab = {}, base = BASE } = {}) => fetch(base + ruta, {
  method: metodo, redirect: 'manual',
  headers: {
    ...(cuerpo ? { 'content-type': 'application/json' } : {}), ...((origen ?? base) ? { origin: origen ?? base } : {}),
    ...(cookie ? { cookie } : {}), 'x-forwarded-for': ip || `10.1.${Math.floor(++ipN / 250)}.${ipN % 250}`, ...cab,
  },
  body: cuerpo ? JSON.stringify(cuerpo) : undefined,
});
const jsonDe = async r => ({ r, d: await r.json() });
const firmar = (cuerpo, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${crypto.createHmac('sha256', WHSEC).update(`${t}.${cuerpo}`).digest('hex')}`;
let evN = 0;
const webhook = async (tipo, objeto, { livemode = false, id = `evt_${++evN}`, firma } = {}) => {
  const c = JSON.stringify({ id, type: tipo, livemode, data: { object: objeto } });
  return jsonDe(await fetch(BASE + '/api/pagos/stripe', { method: 'POST', headers: { 'stripe-signature': firma ?? firmar(c) }, body: c }));
};
const sesionPagada = (p, cambios = {}) => ({
  id: p.pasarela_sesion, object: 'checkout.session', payment_status: 'paid', status: 'complete', amount_total: p.total_centavos,
  currency: p.moneda, payment_intent: 'pi_' + p.folio, livemode: p.modo === 'real', metadata: { pedido_id: p.id, folio: p.folio }, ...cambios,
});
const cron = async (base = BASE) => (await jsonDe(await pedir('/api/cron/reintentos', { base, cab: { authorization: 'Bearer cron-local' } }))).d;
const cliente = { nombre: 'Israel Prueba', email: 'a@prueba.test', telefono: '+52 55 1234 5678',
  direccion: { calle: 'Calle 1', colonia: 'Centro', cp: '06000', ciudad: 'CDMX', estado: 'CDMX', pais: 'MX' } };

try {
  console.log('Landing y lista de espera');
  {
    const landing = await (await pedir('/')).text();
    assert.match(landing, /id="form"/); assert.match(landing, /id="countdown"/);
    assert.doesNotMatch(landing, /<nav|burger|drawer|merch|tienda|#musica|#tazos|#archivo/i);
    assert.deepEqual(landing.match(/<a [^>]*href="[^"]*"/g), ['<a class="brand" href="./"']);
    ok('landing: contador y formulario, sin menú ni enlaces a otras secciones');
    const { fechaDrop } = await import('../api/_lib/seguridad.js');
    const previo = process.env.DROP_AT;
    delete process.env.DROP_AT; assert.equal(fechaDrop(), '2026-12-19T01:00:00.000Z');
    process.env.DROP_AT = 'mañana'; assert.equal(fechaDrop(), null);
    if (previo === undefined) delete process.env.DROP_AT; else process.env.DROP_AT = previo;
    ok('sin DROP_AT se usa el 18 dic 7:00 PM CDMX; con un valor inválido no se muestra fecha');
  }
  {
    const r = await pedir('/api/config');
    const d = await r.json();
    assert.equal(d.drop, '2026-12-19T01:00:00.000Z'); assert.equal(d.merch, 'cerrada');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    ok('config: drop 18 dic 7:00 PM CDMX, merch cerrada y sin caché (el desfase de reloj no se atrasa)');
  }
  {
    assert.equal((await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: 'a@prueba.test' }, origen: '' })).status, 403);
    assert.equal((await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: 'a@prueba.test' }, origen: 'https://malo.example' })).status, 403);
    ok('alta sin Origin o desde origen ajeno → 403');
    const pre = await pedir('/api/suscribir', { metodo: 'OPTIONS', origen: 'https://joshgarden.github.io', cab: { 'access-control-request-method': 'POST' } });
    assert.equal(pre.headers.get('access-control-allow-origin'), 'https://joshgarden.github.io'); ok('CORS permite la copia de GitHub Pages');
  }
  {
    const { r, d } = await jsonDe(await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: 'no-es-correo' } }));
    assert.equal(r.status, 422); assert.equal(d.error, 'email_invalido'); ok('correo inválido → 422');
  }
  {
    const { r, d } = await jsonDe(await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: 'a@prueba.test' } }));
    assert.equal(r.status, 201); assert.equal(d.estado, 'nuevo'); assert.equal(d.correo, 'enviado');
    assert.equal(resend.llamadas.length, 1); assert.equal(resend.llamadas[0].de, 'Tony Aguirre <compra@tonyaguirre.com.mx>');
    ok('alta nueva guardada + confirmación enviada una vez');
    const m = resend.llamadas[0];
    assert.equal(m.asunto, 'Ya estás en la lista · Tony Aguirre'); assert.equal(m.responder, 'compra@tonyaguirre.com.mx');
    for (const t of ['Ya estás', 'en la lista', 'Registramos', 'a@prueba.test', 'Próximo drop', '18 dic', 'viernes · 7:00 PM', 'Hora de la Ciudad de México · 2026',
      'Ver la cuenta regresiva', 'alt="TONY AGUIRRE"', 'https://tonyaguirre.com.mx/assets/correo/hero.jpg', 'https://tonyaguirre.com.mx/assets/correo/tazos.jpg',
      'display:none', 'El próximo drop llega el viernes 18 de diciembre a las 7:00 PM, hora CDMX', '<!--[if mso]>', 'max-width:600px']) assert.ok(m.html.includes(t), t);
    assert.doesNotMatch(m.html, /\.webp|src="http:|src="https?:\/\/localhost|acceso anticipado|compra disponible|ya puedes comprar|tienda abierta/i);
    for (const src of m.html.match(/<img [^>]*>/g)) { assert.match(src, /src="https:\/\//); assert.match(src, /alt="/); assert.match(src, /width="\d+"/); }
    assert.match(m.texto, /YA ESTÁS EN LA LISTA/); assert.match(m.texto, /Registramos a@prueba\.test/);
    assert.match(m.texto, /Próximo drop: viernes 18 de diciembre de 2026, 7:00 PM \(hora de la Ciudad de México\)/);
    assert.match(m.texto, /http:\/\/localhost:5330/); assert.doesNotMatch(m.texto, /</);
    ok('confirmación: asunto, preheader, fecha del drop 18 dic 7:00 PM CDMX, CTA, imágenes JPG por HTTPS con alt y ancho, versión texto; sin WebP ni promesas de compra');
    for (const ruta of ['/assets/correo/hero.jpg', '/assets/correo/tazos.jpg', '/assets/correo/logo.jpg']) {
      const r = await pedir(ruta); assert.equal(r.status, 200, ruta); assert.equal(r.headers.get('content-type'), 'image/jpeg', ruta);
    }
    const fila = (await db.query(`select * from suscriptores where email_norm = 'a@prueba.test'`)).rows[0];
    assert.equal(fila.email_norm, 'a@prueba.test'); assert.ok(fila.creado instanceof Date); assert.equal(fila.origen, 'localhost:5330');
    assert.equal(fila.correo_estado, 'enviado'); assert.ok(fila.correo_enviado instanceof Date); assert.equal(fila.correo_proveedor_id, 'em_1');
    assert.equal(fila.correo_intentos, 1); assert.match(fila.ip_hash, /^[0-9a-f]{32}$/); assert.ok(!fila.ip_hash.includes("10.1."));
    ok('persistencia: correo normalizado, fecha, origen, estado/fecha/ID del envío; IP solo como hash');
    const { r: r2, d: d2 } = await jsonDe(await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: '  A@Prueba.TEST ' } }));
    assert.equal(r2.status, 200); assert.equal(d2.estado, 'existente'); assert.equal(resend.llamadas.length, 1);
    ok('duplicado (mayúsculas/espacios) → existente, sin segundo correo');
  }
  {
    const { d } = await jsonDe(await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: 'tercero@ejemplo.com' } }));
    assert.equal(d.estado, 'nuevo'); assert.equal(d.correo, 'no_enviado'); assert.equal(resend.llamadas.length, 1);
    ok('fuera de CORREO_SOLO_A: guardado («nuevo») y correo reportado aparte como no enviado');
    const { r } = await jsonDe(await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: 'bot@ejemplo.com', sitio: 'http://spam' } }));
    assert.equal(r.status, 201);
    assert.equal((await db.query(`select count(*)::int c from suscriptores where email_norm = 'bot@ejemplo.com'`)).rows[0].c, 0);
    ok('campo trampa: responde igual pero no guarda');
  }
  {
    resend.fallar = true;
    const { d } = await jsonDe(await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: 'b@prueba.test' } }));
    assert.equal(d.estado, 'nuevo'); assert.equal(d.correo, 'fallido');
    resend.fallar = false;
    assert.equal((await pedir('/api/cron/reintentos')).status, 401);
    assert.equal((await cron()).suscriptores.enviado, 1);
    const llamadasB = resend.llamadas.filter(l => l.para === 'b@prueba.test');
    assert.equal(llamadasB.length, 2); assert.equal(llamadasB[0].idem, llamadasB[1].idem);
    assert.deepEqual((await cron()).suscriptores, {});
    ok('envío fallido: alta persiste; cron reintenta con la misma clave de idempotencia y no repite');
  }
  {
    let ultimo;
    for (let i = 0; i < 9; i++) ultimo = await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: `flood${i}@ejemplo.com` }, ip: '10.9.9.9' });
    assert.equal(ultimo.status, 429); ok('límite por IP: el 9.º intento en 10 min → 429');
  }
  {
    await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: '=1+1@ejemplo.com' } });
    await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: '-cmd@ejemplo.com' } });
    const csv = await (await pedir('/api/admin/suscriptores', { cab: { authorization: 'Bearer admin-local' } })).text();
    assert.match(csv, /^"'=1\+1@ejemplo\.com"/m); assert.match(csv, /^"'-cmd@ejemplo\.com"/m); assert.match(csv, /^"a@prueba\.test"/m);
    assert.equal((await pedir('/api/admin/suscriptores')).status, 401);
    ok('CSV protegido por ADMIN_KEY y con fórmulas neutralizadas (=, -) sin bloquear esos correos');
    assert.match(csv, /^email,email_normalizado,registrado,origen,correo,correo_enviado,correo_id$/m);
    assert.match(csv, /^"a@prueba\.test","a@prueba\.test","\d{4}-[^"]+","localhost:5330","enviado","\d{4}-[^"]+","em_1"$/m);
    ok('CSV incluye correo normalizado, registro, origen y estado/fecha/ID del envío');

    const prueba = async (email, auth = 'Bearer admin-local') => jsonDe(await pedir('/api/admin/correo-prueba', { metodo: 'POST', cuerpo: { email }, cab: auth ? { authorization: auth } : {} }));
    assert.equal((await prueba('hola@tonyaguirre.com.mx', null)).r.status, 401);
    assert.equal((await prueba('hola@tonyaguirre.com.mx', 'Bearer otra')).r.status, 401);
    assert.equal((await prueba('tercero@ejemplo.com')).r.status, 403);
    assert.equal((await prueba('a@prueba.test')).r.status, 403);
    assert.equal((await prueba('nadie@tonyaguirre.com.mx')).r.status, 404);
    assert.equal((await prueba('otro@tonyaguirre.com.mx')).r.status, 409);
    ok('envío de prueba: sin llave → 401; terceros o fuera del dominio → 403; no registrado → 404; fuera de la lista permitida → 409');
    const n0 = resend.llamadas.length;
    assert.equal((await jsonDe(await pedir('/api/suscribir', { metodo: 'POST', cuerpo: { email: 'hola@tonyaguirre.com.mx' } }))).d.correo, 'enviado');
    const antes = (await db.query(`select * from suscriptores where email_norm = 'hola@tonyaguirre.com.mx'`)).rows[0];
    const total0 = (await db.query('select count(*)::int n from suscriptores')).rows[0].n;
    const { r: rp, d: dp } = await prueba(' Hola@TonyAguirre.com.mx ');
    assert.equal(rp.status, 200); assert.equal(dp.enviado, true); assert.equal(dp.proveedor_id, `em_${n0 + 2}`);
    const ult = resend.llamadas.at(-1);
    assert.equal(resend.llamadas.length, n0 + 2); assert.equal(ult.para, 'hola@tonyaguirre.com.mx');
    assert.equal(ult.asunto, '[Prueba] Ya estás en la lista · Tony Aguirre'); assert.match(ult.idem, /^prueba-suscriptores-\d+-\d+$/);
    assert.notEqual(ult.idem, resend.llamadas.at(-2).idem); assert.ok(ult.html.includes('Ya estás'));
    assert.deepEqual((await db.query(`select * from suscriptores where email_norm = 'hola@tonyaguirre.com.mx'`)).rows[0], antes);
    assert.equal((await db.query('select count(*)::int n from suscriptores')).rows[0].n, total0);
    ok('envío de prueba a un buzón propio ya registrado: 1 correo «[Prueba]», sin tocar ni duplicar su registro');
    assert.equal((await prueba('hola@tonyaguirre.com.mx')).r.status, 200);
    assert.equal((await prueba('hola@tonyaguirre.com.mx')).r.status, 200);
    assert.equal((await prueba('hola@tonyaguirre.com.mx')).r.status, 429);
    assert.equal(resend.llamadas.length, n0 + 4);
    ok('envío de prueba limitado a 3 por hora');
  }

  console.log('Merch cerrada');
  {
    const regresa = async (ruta, base) => {
      const r = await pedir(ruta, { base });
      assert.equal(r.status, 302, ruta); assert.equal(r.headers.get('location'), '/', ruta);
      assert.equal(r.headers.get('set-cookie'), null, ruta); assert.equal(r.headers.get('cache-control'), 'no-store', ruta);
      assert.equal(await r.text(), '', ruta);
    };
    const variantes = ['merch', 'tienda', 'pedido'].flatMap(x => [`/${x}`, `/${x}/`, `/${x}.html`, `/${x}.html/`, `/${x}/index.html`]);
    for (const ruta of [...variantes, '/merch?acceso=incorrecta', '/pedido?f=TA-AAAAAA&t=x']) await regresa(ruta);
    ok('merch, tienda y pedido (con barra, .html, index.html o clave mala) → 302 a la landing, sin contenido ni cookie');
    const srvCero = await arrancar(P_CERO, { DROP_AT: '2020-01-01T00:00:00-06:00' });
    try {
      const base = `http://localhost:${P_CERO}`;
      for (const ruta of variantes) await regresa(ruta, base);
      assert.equal((await jsonDe(await pedir('/api/config', { base }))).d.merch, 'cerrada');
      assert.equal((await pedir('/api/tienda/catalogo', { base })).status, 403);
      assert.equal((await pedir('/api/tienda/pedido', { base, metodo: 'POST', cuerpo: { lineas: [] } })).status, 403);
    } finally { srvCero.kill(); }
    ok('con el contador en cero la tienda sigue cerrada: páginas a la landing y API 403');
    for (const x of ['merch', 'tienda', 'pedido']) for (const [f, destino] of [[`${x}.html`, './'], [`${x}/index.html`, '../']]) {
      const t = await readFile(new URL(`../${f}`, import.meta.url), 'utf8');
      assert.ok(t.includes(`location.replace('${destino}')`) && t.includes(`url=${destino}"`), f); assert.doesNotMatch(t, /muy pronto|playera|assets\//i, f);
    }
    ok('copia estática de GitHub Pages: merch, tienda y pedido solo regresan a la landing');
    for (const ruta of ['/_privado/tienda.html', '/_privado/pedido.html', '/api/_lib/db.js', '/package.json', '/db/esquema.sql', '/scripts/migrar.mjs', '/pruebas/e2e.mjs', '/vercel.json']) {
      assert.equal((await pedir(ruta)).status, 404, ruta);
    }
    ok('archivos privados, código interno, base y configuración → 404');
    for (const [ruta, m] of [['/api/tienda/catalogo', 'GET'], ['/api/tienda/cotizar', 'POST'], ['/api/tienda/pedido', 'POST'], ['/api/tienda/pedido?f=TA-AAAAAA&t=x', 'GET']]) {
      assert.equal((await pedir(ruta, { metodo: m, cuerpo: m === 'POST' ? { lineas: [] } : undefined })).status, 403, ruta);
    }
    ok('API de tienda sin vista previa → 403');
  }

  console.log('Vista previa y carrito (modo prueba)');
  const r303 = await pedir(`/merch?acceso=${PREVIEW}`);
  assert.equal(r303.status, 303); assert.equal(r303.headers.get('location'), '/merch');
  assert.match(r303.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/);
  const cookie = r303.headers.get('set-cookie').split(';')[0];
  ok('acceso correcto → cookie HttpOnly y redirección sin la clave');
  {
    const r = await pedir('/merch', { cookie });
    assert.match(await r.text(), /Continuar al pago/); assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal((await pedir('/api/tienda/catalogo', { cookie: cookie.replace(/\.[0-9a-f]+$/, '.' + '0'.repeat(64)) })).status, 403);
    ok('con cookie → tienda privada (noindex); cookie con firma falsa → 403');
  }
  {
    const { d } = await jsonDe(await pedir('/api/tienda/catalogo', { cookie }));
    assert.equal(d.productos.length, 3); assert.equal(d.moneda, 'usd'); assert.equal(d.modo, 'prueba');
    assert.equal(d.cobertura_definida, false); assert.equal(d.paises_envio, null);
    for (const p of d.productos) {
      assert.deepEqual(p.variantes.map(v => v.talla), ['S', 'M', 'L', 'XL']);
      for (const v of p.variantes) { assert.equal(v.precio_centavos, 3500); assert.equal(v.sin_confirmar, true); }
    }
    ok('catálogo: 3 playeras × S/M/L/XL a US$35, sin confirmar, cobertura de envío sin definir');
  }
  {
    const { d } = await jsonDe(await pedir('/api/tienda/cotizar', { metodo: 'POST', cookie, cuerpo: { lineas: [
      { variante: 'playera-tony-s', cantidad: 1 }, { variante: 'playera-tony-m', cantidad: 1 }, { variante: 'playera-tony-s', cantidad: 1 }, { variante: 'playera-ranger-xl', cantidad: 1 },
    ] } }));
    assert.equal(d.lineas.length, 3); assert.equal(d.lineas[0].cantidad, 2);
    assert.equal(d.subtotal_centavos, 14000); assert.equal(d.envio_centavos, 800); assert.equal(d.total_centavos, 14800);
    ok('2 Tony S + 1 Tony M + 1 Ranger XL = USD 140 + USD 8 envío = USD 148 (líneas por producto+talla)');
    assert.equal((await pedir('/api/tienda/cotizar', { metodo: 'POST', cookie, cuerpo: { lineas: [{ variante: 'playera-tony-m', cantidad: 11 }] } })).status, 400);
    for (const cantidad of [-1, 1.5, 0]) assert.equal((await pedir('/api/tienda/cotizar', { metodo: 'POST', cookie, cuerpo: { lineas: [{ variante: 'playera-tony-m', cantidad }] } })).status, 400);
    const { d: d3 } = await jsonDe(await pedir('/api/tienda/cotizar', { metodo: 'POST', cookie, cuerpo: { lineas: [{ variante: 'no-existe', cantidad: 1 }] } }));
    assert.equal(d3.problemas[0].motivo, 'no_disponible'); assert.equal(d3.total_centavos, 0);
    ok('cantidades 11, −1, 1.5 y 0 → 400; variante inexistente → problema y total 0');
  }
  const crear = async (lineas, opts = {}) => jsonDe(await pedir('/api/tienda/pedido', { metodo: 'POST', cookie, cuerpo: { lineas, cliente: opts.cliente || cliente }, base: opts.base }));
  {
    const { r, d } = await jsonDe(await pedir('/api/tienda/pedido', { metodo: 'POST', cookie, cuerpo: { lineas: [{ variante: 'playera-tony-m', cantidad: 1 }], cliente: { nombre: '', email: 'x' } } }));
    assert.equal(r.status, 422); assert.ok(d.errores.nombre && d.errores.email && d.errores.calle && d.errores.pais);
    const { r: r2, d: d2 } = await crear([{ variante: 'playera-tony-m', cantidad: 1 }], { cliente: { ...cliente, direccion: { ...cliente.direccion, pais: 'México' } } });
    assert.equal(r2.status, 422); assert.ok(d2.errores.pais);
    ok('datos incompletos → 422 por campo; país debe ser código ISO (no texto libre)');
  }
  let pedido1;
  {
    const { r, d } = await crear([{ variante: 'playera-tony-m', cantidad: 2 }, { variante: 'playera-ranger-xl', cantidad: 1 }]);
    assert.equal(r.status, 201); assert.match(d.folio, /^TA-[A-Z0-9]{6}$/); assert.match(d.pagar_url, /checkout\.stripe\.test/);
    pedido1 = d;
    const s = stripe.sesiones.at(-1).f;
    assert.equal(s.get('mode'), 'payment'); assert.equal(s.get('line_items[0][price_data][unit_amount]'), '3500');
    assert.equal(s.get('line_items[0][quantity]'), '2'); assert.equal(s.get('line_items[0][price_data][currency]'), 'usd');
    assert.equal(s.get('line_items[0][price_data][product_data][metadata][variante_id]'), 'playera-tony-m');
    assert.equal(s.get('shipping_options[0][shipping_rate_data][fixed_amount][amount]'), '800');
    assert.equal(s.get('metadata[lineas]'), 'playera-tony-m:2,playera-ranger-xl:1');
    assert.match(stripe.sesiones.at(-1).idem, /^checkout-/);
    ok('pedido 201 → Stripe Checkout con precios del servidor, tallas y cantidades en metadata');
    const { d: v } = await jsonDe(await pedir(`/api/tienda/pedido?f=${d.folio}&t=${d.token}`, { cookie }));
    assert.equal(v.pedido.estado, 'pendiente_pago'); assert.equal(v.pedido.total_centavos, 3 * 3500 + 800); assert.ok(v.pedido.pagar_url);
    assert.equal((await pedir(`/api/tienda/pedido?f=${d.folio}&t=otro`, { cookie })).status, 404);
    ok('detalle con token → pendiente; token incorrecto → 404');
  }

  console.log('Inventario aislado en modo prueba');
  {
    await db.query(`update variantes set stock = 1 where id = 'playera-tazos-s'`);
    const { r, d } = await crear([{ variante: 'playera-tazos-s', cantidad: 3 }]);
    assert.equal(r.status, 201);
    assert.equal(await stockDe('playera-tazos-s'), 1);
    const l = (await db.query('select stock_descontado from pedido_lineas l join pedidos p on p.id = l.pedido_id where p.folio = $1', [d.folio])).rows[0];
    assert.equal(l.stock_descontado, false);
    const p = await pedidoDe(d.folio);
    assert.equal((await webhook('checkout.session.expired', { id: 'cs_ajena', metadata: { pedido_id: p.id } })).d.resultado, 'sesion_distinta');
    assert.equal((await pedidoDe(d.folio)).estado, 'pendiente_pago');
    assert.equal((await webhook('checkout.session.expired', { id: p.pasarela_sesion, metadata: { pedido_id: p.id } }, { livemode: true })).d.resultado, 'sesion_distinta');
    assert.equal((await webhook('checkout.session.expired', { id: p.pasarela_sesion, metadata: { pedido_id: p.id } })).d.resultado, 'liberado');
    assert.equal((await pedidoDe(d.folio)).estado, 'expirado'); assert.equal(await stockDe('playera-tazos-s'), 1);
    ok('modo prueba no aparta ni devuelve inventario real; vencida con sesión o modo ajenos no libera, la suya sí');
    const { d: pg2 } = await webhook('checkout.session.completed', sesionPagada(await pedidoDe(d.folio)));
    assert.equal(pg2.resultado, 'pagado'); assert.equal(await stockDe('playera-tazos-s'), 1);
    ok('pago tardío en prueba (tras vencer) → pagado sin tocar inventario');
  }

  console.log('Webhook de Stripe');
  const p1 = await pedidoDe(pedido1.folio);
  {
    const ev = JSON.stringify({ id: 'evt_x', type: 'checkout.session.completed', livemode: false, data: { object: sesionPagada(p1) } });
    const ahora = Math.floor(Date.now() / 1000);
    const mal = await fetch(BASE + '/api/pagos/stripe', { method: 'POST', headers: { 'stripe-signature': 't=1,v1=abc' }, body: ev });
    const vieja = await fetch(BASE + '/api/pagos/stripe', { method: 'POST', headers: { 'stripe-signature': firmar(ev, ahora - 3600) }, body: ev });
    const otraLlave = `t=${ahora},v1=${crypto.createHmac('sha256', 'whsec_otra').update(`${ahora}.${ev}`).digest('hex')}`;
    const ajena = await fetch(BASE + '/api/pagos/stripe', { method: 'POST', headers: { 'stripe-signature': otraLlave }, body: ev });
    assert.deepEqual([mal.status, vieja.status, ajena.status], [400, 400, 400]);
    assert.equal((await pedidoDe(pedido1.folio)).estado, 'pendiente_pago');
    ok('firma inválida, vencida o de otra llave → 400, sin cambios');
  }
  const revision = async (cambios, opts) => {
    const { d } = await crear([{ variante: 'playera-tony-l', cantidad: 1 }]);
    const p = await pedidoDe(d.folio);
    const antes = resend.llamadas.length;
    const w = await webhook('checkout.session.completed', sesionPagada(p, cambios), opts);
    const ahora = await pedidoDe(d.folio);
    const { d: vista } = await jsonDe(await pedir(`/api/tienda/pedido?f=${d.folio}&t=${d.token}`, { cookie }));
    assert.equal(w.d.resultado, 'en_revision'); assert.equal(ahora.estado, 'en_revision'); assert.ok(ahora.requiere_revision);
    assert.equal(ahora.pagado_en, null); assert.equal(resend.llamadas.length, antes);
    assert.equal(vista.pedido.estado_texto, 'Pago en revisión'); assert.equal(vista.pedido.pagar_url, null);
    return { p, d, ahora };
  };
  {
    const { p, ahora } = await revision({ amount_total: 100 });
    assert.match(ahora.requiere_revision, /importe 100 ≠ 4300/);
    const ev = (await db.query(`select detalle from eventos_pasarela where pedido_id = $1`, [p.id])).rows[0].detalle;
    assert.equal(ev.amount_total, 100); assert.equal(ev.sesion, p.pasarela_sesion); assert.equal(JSON.stringify(ev).includes('@'), false);
    assert.equal((await webhook('checkout.session.completed', sesionPagada(p))).d.resultado, 'ya_en_revision');
    ok('importe distinto → «en revisión»: no es compra confirmada, sin correo, evento guardado; un aviso posterior no lo «arregla»');
    await revision({ currency: 'mxn' });
    ok('moneda distinta → en revisión');
    await revision({}, { livemode: true });
    ok('livemode=true sobre pedido de modo prueba → en revisión');
    await revision({ id: 'cs_otra' });
    ok('sesión distinta a la del pedido → en revisión');
    const pagadosAntes = (await db.query(`select count(*)::int n from pedidos where estado = 'pagado'`)).rows[0].n;
    const correosAntes = resend.llamadas.length;
    for (const [nombre, cambios, motivo] of [
      ['amount_total ausente', { amount_total: undefined }, /importe null/],
      ['amount_total null', { amount_total: null }, /importe null/],
      ['amount_total texto', { amount_total: '4300' }, /importe "4300"/],
      ['amount_total no numérico', { amount_total: 'abc' }, /importe "abc"/],
      ['amount_total decimal', { amount_total: 4300.5 }, /importe 4300\.5/],
      ['currency ausente', { currency: undefined }, /moneda null/],
      ['currency null', { currency: null }, /moneda null/],
      ['currency vacía', { currency: '' }, /moneda ""/],
    ]) {
      const { ahora } = await revision(cambios);
      assert.match(ahora.requiere_revision, motivo, nombre);
    }
    assert.equal((await db.query(`select count(*)::int n from pedidos where estado = 'pagado'`)).rows[0].n, pagadosAntes);
    assert.equal(resend.llamadas.length, correosAntes);
    ok('paid firmado sin importe (ausente/null/texto/no numérico/decimal) o sin moneda → en revisión: 0 confirmaciones, 0 correos');
  }
  {
    const { d } = await crear([{ variante: 'playera-tony-l', cantidad: 1 }]);
    const p = await pedidoDe(d.folio);
    assert.equal((await webhook('checkout.session.completed', sesionPagada(p, { payment_status: 'unpaid' }))).d.resultado, 'pago_no_completado');
    assert.equal((await pedidoDe(d.folio)).estado, 'pendiente_pago');
    ok('completed con payment_status ≠ paid → sigue pendiente');
  }
  {
    const antes = resend.llamadas.length;
    const { d } = await webhook('checkout.session.completed', sesionPagada(p1), { id: 'evt_pago1' });
    assert.equal(d.resultado, 'pagado');
    const p = await pedidoDe(pedido1.folio);
    assert.equal(p.estado, 'pagado'); assert.equal(p.pasarela_pago, 'pi_' + p1.folio); assert.equal(p.correo_estado, 'enviado'); assert.equal(p.requiere_revision, null);
    assert.equal(resend.llamadas.length, antes + 1); assert.match(resend.llamadas.at(-1).asunto, /Pago recibido/);
    assert.equal((await webhook('checkout.session.completed', sesionPagada(p1), { id: 'evt_pago1' })).d.resultado, 'duplicado');
    assert.equal((await webhook('checkout.session.completed', sesionPagada(p1))).d.resultado, 'ya_pagado');
    assert.equal(resend.llamadas.length, antes + 1);
    const { d: v } = await jsonDe(await pedir(`/api/tienda/pedido?f=${pedido1.folio}&t=${pedido1.token}`, { cookie }));
    assert.equal(v.pedido.estado, 'pagado'); assert.equal(v.pedido.pagar_url, null);
    ok('pago que cuadra → pagado con un solo correo; evento duplicado y aviso repetido no duplican nada');
  }
  {
    const antes = resend.llamadas.length;
    await db.query(`update pedidos set correo_estado = 'fallido', correo_intentos = 1 where estado = 'en_revision'`);
    const c = await cron();
    assert.deepEqual(c.pedidos, {}); assert.equal(resend.llamadas.length, antes);
    ok('cron no envía correo de pedido a pedidos en revisión (solo pagados y validados)');
  }

  console.log('Cobertura de envío');
  {
    await cobertura(['MX']);
    const { d } = await jsonDe(await pedir('/api/tienda/catalogo', { cookie }));
    assert.equal(d.cobertura_definida, true); assert.deepEqual(d.paises_envio, ['MX']);
    const { r, d: e } = await crear([{ variante: 'playera-tony-m', cantidad: 1 }], { cliente: { ...cliente, direccion: { ...cliente.direccion, pais: 'US' } } });
    assert.equal(r.status, 422); assert.match(e.errores.pais, /no enviamos/);
    assert.equal((await crear([{ variante: 'playera-tony-m', cantidad: 1 }])).r.status, 201);
    ok('con cobertura ["MX"]: dirección en US → 422; en MX → 201 (USD no implica EE. UU.)');
    await cobertura(null);
  }

  console.log('Modo real (clave live simulada contra el Stripe falso)');
  {
    await db.query(`update variantes set stock = 1 where id = 'playera-tazos-s'`);
    const { r: r0, d: e } = await crear([{ variante: 'playera-tazos-s', cantidad: 1 }], { base: BASE_REAL });
    assert.equal(r0.status, 503); assert.equal(e.error, 'cobertura_sin_definir'); assert.equal(await stockDe('playera-tazos-s'), 1);
    ok('real con cobertura sin definir → 503, checkout bloqueado y nada apartado');
    await cobertura(['MX']);
    const { d } = await jsonDe(await pedir('/api/tienda/catalogo', { cookie, base: BASE_REAL }));
    const vs = d.productos.flatMap(p => p.variantes);
    assert.equal(d.modo, 'real');
    assert.ok(vs.filter(v => v.id !== 'playera-tazos-s').every(v => !v.disponible && v.motivo === 'stock_sin_confirmar'));
    assert.equal(vs.find(v => v.id === 'playera-tazos-s').disponible, true);
    assert.equal((await crear([{ variante: 'playera-tony-m', cantidad: 1 }], { base: BASE_REAL })).r.status, 409);
    ok('real: existencias sin confirmar no se venden (409); solo la variante con stock confirmado');
    assert.equal((await crear([{ variante: 'playera-tazos-s', cantidad: 2 }], { base: BASE_REAL })).r.status, 409);
    const { r: r3, d: real1 } = await crear([{ variante: 'playera-tazos-s', cantidad: 1 }], { base: BASE_REAL });
    assert.equal(r3.status, 201); assert.equal(await stockDe('playera-tazos-s'), 0);
    assert.match(stripe.sesiones.at(-1).clave, /sk_live_simulada/);
    assert.equal((await crear([{ variante: 'playera-tazos-s', cantidad: 1 }], { base: BASE_REAL })).r.status, 409);
    ok('real: reserva atómica (pide 2 con 1 → 409; aparta 1 → stock 0; el siguiente → 409)');
    const pr = await pedidoDe(real1.folio);
    assert.equal((await webhook('checkout.session.completed', sesionPagada(pr), { livemode: false })).d.resultado, 'en_revision');
    assert.equal(await stockDe('playera-tazos-s'), 0);
    ok('real: pago con livemode=false → en revisión y las piezas siguen apartadas');
    await db.query(`update variantes set stock = 1 where id = 'playera-tazos-s'`);
    const { d: real2 } = await crear([{ variante: 'playera-tazos-s', cantidad: 1 }], { base: BASE_REAL });
    const pr2 = await pedidoDe(real2.folio);
    assert.equal((await webhook('checkout.session.expired', { id: pr2.pasarela_sesion, livemode: true, metadata: { pedido_id: pr2.id } }, { livemode: true })).d.resultado, 'liberado');
    assert.equal(await stockDe('playera-tazos-s'), 1);
    assert.equal((await webhook('checkout.session.completed', sesionPagada(pr2), { livemode: true })).d.resultado, 'pagado');
    assert.equal(await stockDe('playera-tazos-s'), 0);
    ok('real: vencida devuelve la pieza; pago tardío que cuadra la vuelve a tomar y queda pagado');
    await db.query(`update variantes set stock = 1 where id = 'playera-tazos-s'`);
    stripe.fallar = true;
    const { r: r4 } = await crear([{ variante: 'playera-tazos-s', cantidad: 1 }], { base: BASE_REAL });
    stripe.fallar = false;
    assert.equal(r4.status, 502); assert.equal(await stockDe('playera-tazos-s'), 1);
    ok('real: falla de Stripe al crear la sesión → 502, pedido cancelado y pieza devuelta');
    await cobertura(null);
    await db.query(`update variantes set stock = null`);
  }

  console.log('Conciliación del cron');
  {
    const mk = async () => { const { d } = await crear([{ variante: 'playera-tony-xl', cantidad: 1 }]); return pedidoDe(d.folio); };
    const pagadaSinWebhook = await mk(), vencida = await mk(), sinSesion = await mk(), abierta = await mk();
    const vencidaLive = await mk(), vencidaSinModo = await mk(), vencidaAjena = await mk();
    await db.query(`update pedidos set reserva_expira = now() - interval '2 hours' where id = any($1)`,
      [[pagadaSinWebhook.id, vencida.id, sinSesion.id, abierta.id, vencidaLive.id, vencidaSinModo.id, vencidaAjena.id]]);
    stripe.estados[vencidaLive.pasarela_sesion] = { status: 'expired', payment_status: 'unpaid', livemode: true };
    stripe.estados[vencidaSinModo.pasarela_sesion] = { status: 'expired', payment_status: 'unpaid', livemode: undefined };
    stripe.estados[vencidaAjena.pasarela_sesion] = { status: 'expired', payment_status: 'unpaid', metadata: { pedido_id: vencida.id } };
    await db.query(`update pedidos set pasarela_sesion = null where id = $1`, [sinSesion.id]);
    stripe.estados[pagadaSinWebhook.pasarela_sesion] = { status: 'complete', payment_status: 'paid' };
    stripe.estados[vencida.pasarela_sesion] = { status: 'expired', payment_status: 'unpaid' };
    const c = await cron();
    assert.equal(c.conciliacion.pagado_sin_webhook, 1); assert.equal(c.conciliacion.liberado, 1); assert.equal(c.conciliacion.abierta, 1);
    assert.equal(c.conciliacion.modo_distinto, 2); assert.equal(c.conciliacion.respuesta_inesperada, 1);
    const e = async p => (await db.query('select estado, requiere_revision from pedidos where id = $1', [p.id])).rows[0];
    assert.equal((await e(pagadaSinWebhook)).estado, 'pendiente_pago'); assert.match((await e(pagadaSinWebhook)).requiere_revision, /conciliar/);
    assert.equal((await e(vencida)).estado, 'expirado');
    assert.equal((await e(sinSesion)).estado, 'expirado');
    assert.equal((await e(abierta)).estado, 'pendiente_pago');
    for (const p of [vencidaLive, vencidaSinModo, vencidaAjena]) assert.equal((await e(p)).estado, 'pendiente_pago');
    ok('cron: no libera por reloj una sesión pagada sin webhook (la marca para conciliar); libera la vencida según Stripe y la que no tenía sesión');
    assert.equal((await webhook('checkout.session.completed', sesionPagada(pagadaSinWebhook))).d.resultado, 'pagado');
    assert.equal((await e(pagadaSinWebhook)).requiere_revision, null);
    ok('el webhook que llega tarde la confirma y limpia la nota de conciliación');
    ok('cron: sesión vencida con livemode=true (pedido de prueba), sin livemode o de otro pedido → no libera nada');
    await cobertura(['MX']);
    await db.query(`update variantes set stock = 1 where id = 'playera-tazos-s'`);
    const { r: rr, d: dr } = await crear([{ variante: 'playera-tazos-s', cantidad: 1 }], { base: BASE_REAL });
    assert.equal(rr.status, 201); assert.equal(await stockDe('playera-tazos-s'), 0);
    const pr = await pedidoDe(dr.folio);
    await db.query(`update pedidos set reserva_expira = now() - interval '2 hours' where id = $1`, [pr.id]);
    stripe.estados[pr.pasarela_sesion] = { status: 'expired', payment_status: 'unpaid', livemode: false };
    const c1 = await cron(BASE_REAL);
    assert.equal(c1.conciliacion.modo_distinto, 1); assert.equal(c1.conciliacion.liberado, undefined);
    assert.equal((await pedidoDe(dr.folio)).estado, 'pendiente_pago'); assert.equal(await stockDe('playera-tazos-s'), 0);
    stripe.estados[pr.pasarela_sesion].livemode = true;
    const c2 = await cron(BASE_REAL);
    assert.equal(c2.conciliacion.liberado, 1);
    assert.equal((await pedidoDe(dr.folio)).estado, 'expirado'); assert.equal(await stockDe('playera-tazos-s'), 1);
    ok('cron real: sesión vencida con livemode=false no devuelve la pieza; con livemode=true sí');
    await cobertura(null); await db.query(`update variantes set stock = null`);
  }
  console.log(`\nTodo bien: ${n} comprobaciones.`);
} catch (e) {
  console.error('\nFALLÓ:', e);
  process.exitCode = 1;
} finally {
  srv.kill(); srvReal.kill(); srvResend.close(); srvStripe.close();
  await db.end(); process.exit(process.exitCode || 0);
}
