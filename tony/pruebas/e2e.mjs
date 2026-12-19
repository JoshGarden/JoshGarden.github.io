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

const P_PRUEBA = 5330, P_RESEND = 5331, P_STRIPE = 5332, P_REAL = 5333, P_CERO = 5334, P_PUB = 5335, P_PUB_REAL = 5336;
const PEDIDOS_CLAVE = 'clave-de-pedidos-local-de-32-caracteres-o-mas';
const BASE = `http://localhost:${P_PRUEBA}`, BASE_REAL = `http://localhost:${P_REAL}`;
const WHSEC = 'whsec_prueba_local', WH_SANDBOX = 'whsec_sandbox_local';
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

const stripe = { operaciones: [], sesiones: [], fallar: false, estados: {} };
const srvStripe = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const enviar = (s, d) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(d)); };
  const m = req.url.split('?')[0].match(/^\/v1\/checkout\/sessions\/([^/?]+)$/);
  if (req.method === 'GET' && m) {
    const id = decodeURIComponent(m[1]);
    return enviar(200, { id, object: 'checkout.session', status: 'open', payment_status: 'unpaid', livemode: false, ...stripe.estados[id] });
  }
  const f = new URLSearchParams(b);
  const op = req.url.match(/^\/v1\/payment_intents\/(pi_[^/]+)\/(capture|cancel)$/);
  if (op) {
    const pi = Object.values(stripe.estados).find(e => e.payment_intent?.id === op[1]).payment_intent;
    stripe.operaciones.push(op[2]);
    if (op[2] === 'capture') {
      assert.equal(f.has('final_capture'), false, 'una autorización de captura única no permite final_capture');
      assert.equal(f.get('amount_to_capture'), String(pi.amount));
      assert.equal(f.get('metadata[validacion_mx]'), 'aprobada');
      pi.status = 'succeeded'; pi.amount_received = pi.amount; pi.metadata.validacion_mx = 'aprobada'; pi.latest_charge.captured = true;
    } else pi.status = 'canceled';
    return enviar(200, pi);
  }
  stripe.sesiones.push({ ruta: req.url, idem: req.headers['idempotency-key'], version: req.headers['stripe-version'], clave: req.headers.authorization, f });
  if (stripe.fallar) return enviar(500, { error: { message: 'caída' } });
  const id = 'cs_test_' + stripe.sesiones.length;
  const sub = [...f].filter(([k]) => k.endsWith('[quantity]')).reduce((s, [, n]) => s + 69900 * Number(n), 0);
  enviar(200, { id, amount_subtotal: sub, amount_total: sub + 10000, currency: 'mxn',
    livemode: req.headers.authorization.includes('_live_'), total_details: { amount_shipping: 10000, amount_discount: 0, amount_tax: 0 }, url: 'https://checkout.stripe.test/' + id });
}).listen(P_STRIPE);

/* ---------- base limpia ---------- */
const db = new pg.Client({ connectionString: DB });
await db.connect();
await db.query(`truncate suscriptores, limites, eventos_pasarela, pedido_lineas, pedidos restart identity cascade`);
await db.query(`update variantes set stock = null`);
await db.query(`update ajustes set valor = valor || '{"paises_envio": ["MX"]}'::jsonb where clave = 'tienda_mx_v1'`);
const cobertura = v => db.query(`update ajustes set valor = jsonb_set(valor, '{paises_envio}', $1::jsonb) where clave = 'tienda_mx_v1'`, [JSON.stringify(v)]);
const stockDe = async id => (await db.query('select stock from variantes where id = $1', [id])).rows[0].stock;
const pedidoDe = async folio => (await db.query('select * from pedidos where folio = $1', [folio])).rows[0];

/* ---------- servidores: uno en modo prueba (sk_test) y otro en modo real (live simulado) ---------- */
const envBase = {
  ...process.env, DATABASE_URL: DB,
  HASH_SAL: 'sal-local', PREVIEW_KEY: PREVIEW, PEDIDOS_CLAVE, CRON_SECRET: 'cron-local', ADMIN_KEY: 'admin-local',
  DROP_AT: '2026-12-18T19:00:00-06:00', MERCH_ESTADO: 'cerrada',
  CORREO_ACTIVO: '1', CORREO_REMITENTE: 'Tony Aguirre <compra@tonyaguirre.com.mx>', CORREO_SOLO_A: 'a@prueba.test,b@prueba.test,hola@tonyaguirre.com.mx,nadie@tonyaguirre.com.mx', CORREO_RESPONDER_A: 'compra@tonyaguirre.com.mx',
  RESEND_API_KEY: 're_local', RESEND_API_BASE: `http://localhost:${P_RESEND}`,
  STRIPE_API_BASE: `http://localhost:${P_STRIPE}`, STRIPE_WEBHOOK_SECRET: WHSEC,
  STRIPE_TEST_WEBHOOK_SECRET: WH_SANDBOX, STRIPE_TEST_EMAIL: 'a@prueba.test',
};
function arrancar(puerto, extra) {
  const p = spawn(process.execPath, ['scripts/servidor-local.mjs'], {
    env: { ...envBase, PORT: String(puerto), SITIO_URL: `http://localhost:${puerto}`, ...extra }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  return new Promise(ok => p.stdout.on('data', d => String(d).includes('Tony local') && ok(p)));
}
const srv = await arrancar(P_PRUEBA, { STRIPE_SECRET_KEY: 'sk_test_local' });
const srvReal = await arrancar(P_REAL, { MERCH_ESTADO: 'abierta', DROP_AT: '2020-01-01T00:00:00Z', STRIPE_SECRET_KEY: 'sk_live_simulada', PAGOS_REALES: '1' });

let n = 0, ipN = 0;
const ok = nombre => console.log(`  ✓ ${++n}. ${nombre}`);
const pedir = (ruta, { metodo = 'GET', cuerpo, cookie, origen, ip, cab = {}, base = BASE } = {}) => fetch(base + ruta, {
  method: metodo, redirect: 'manual',
  headers: {
    'x-vercel-ip-country': 'MX',
    ...(cuerpo ? { 'content-type': 'application/json' } : {}), ...((origen ?? base) ? { origin: origen ?? base } : {}),
    ...(cookie ? { cookie } : {}), 'x-forwarded-for': ip || `10.1.${Math.floor(++ipN / 250)}.${ipN % 250}`, ...cab,
  },
  body: cuerpo ? JSON.stringify(cuerpo) : undefined,
});
const jsonDe = async r => ({ r, d: await r.json() });
// Consulta del estado como lo hace /mi-pedido: POST, sin cookie (otro dispositivo) y con la tienda cerrada.
const estado = (f, t, opts = {}) => pedir('/api/pedido/estado', { metodo: 'POST', cuerpo: { f, t }, ...opts });
const vistaDe = async (f, t) => (await jsonDe(await estado(f, t))).d.pedido;
const tokenEsperado = id => crypto.createHmac('sha256', PEDIDOS_CLAVE).update(`pedido-estado:v1:${id}`).digest('base64url').slice(0, 32);
const enlaceDe = texto => { const m = texto.match(/https:\/\/tonyaguirre\.com\.mx\/mi-pedido#f=(TA-[A-Z0-9]{6})&t=([A-Za-z0-9_-]+)/); return m && { f: m[1], t: m[2], url: m[0] }; };
const admin = (ruta, opts = {}) => pedir(ruta, { cab: { authorization: 'Bearer admin-local' }, ...opts });
const firmar = (cuerpo, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${crypto.createHmac('sha256', WHSEC).update(`${t}.${cuerpo}`).digest('hex')}`;
let evN = 0;
const webhook = async (tipo, objeto, { livemode = false, id = `evt_${++evN}`, firma } = {}) => {
  const c = JSON.stringify({ id, type: tipo, livemode, data: { object: objeto } });
  return jsonDe(await fetch(BASE + '/api/pagos/stripe', { method: 'POST', headers: { 'stripe-signature': firma ?? firmar(c) }, body: c }));
};
const notificarSandbox = async (p, { clave = WH_SANDBOX, live = false, sesion = {}, eventoId = 'sandbox_' + p.folio } = {}) => {
  const c = JSON.stringify({ id: eventoId, type: 'checkout.session.completed', livemode: live,
    data: { object: sesionPagada(p, { livemode: false, ...sesion }) } });
  const t = Math.floor(Date.now() / 1000);
  const firma = `t=${t},v1=${crypto.createHmac('sha256', clave).update(`${t}.${c}`).digest('hex')}`;
  return jsonDe(await fetch(BASE + '/api/pagos/stripe-prueba', { method: 'POST', headers: { 'stripe-signature': firma }, body: c }));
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
    for (const t of ['Ya estás', 'en la lista', 'Registramos', 'a@prueba.test', 'alt="TONY AGUIRRE"',
      'https://tonyaguirre.com.mx/assets/correo/hero.jpg', 'https://tonyaguirre.com.mx/assets/correo/tazos.jpg',
      'display:none', '<!--[if mso]>', 'max-width:600px']) assert.ok(m.html.includes(t), t);
    // La confirmación puede salir después del drop, por ejemplo en un reintento del cron.
    assert.ok(m.html.includes('Ver la cuenta regresiva') || m.html.includes('Visitar el sitio'));
    assert.doesNotMatch(m.html, /\.webp|src="http:|src="https?:\/\/localhost|acceso anticipado|compra disponible|ya puedes comprar|tienda abierta/i);
    for (const src of m.html.match(/<img [^>]*>/g)) { assert.match(src, /src="https:\/\//); assert.match(src, /alt="/); assert.match(src, /width="\d+"/); }
    assert.match(m.texto, /YA ESTÁS EN LA LISTA/); assert.match(m.texto, /Registramos a@prueba\.test/);
    assert.match(m.texto, /http:\/\/localhost:5330/); assert.doesNotMatch(m.texto, /</);
    ok('confirmación: asunto, preheader, CTA, imágenes JPG por HTTPS con alt y ancho, versión texto; sin WebP ni promesas de compra');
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
    assert.equal((await pedir('/api/tienda/pedido?f=TA-AAAAAA&t=x')).status, 405);
    for (const [ruta, m] of [['/api/tienda/catalogo', 'GET'], ['/api/tienda/cotizar', 'POST'], ['/api/tienda/pedido', 'POST']]) {
      assert.equal((await pedir(ruta, { metodo: m, cuerpo: m === 'POST' ? { lineas: [] } : undefined })).status, 403, ruta);
    }
    ok('API de tienda sin vista previa → 403 (y el detalle por GET con token en la URL ya no existe: 405)');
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
    assert.equal(d.productos.length, 3); assert.equal(d.moneda, 'mxn'); assert.equal(d.modo, 'prueba');
    assert.equal(d.cobertura_definida, true); assert.deepEqual(d.paises_envio, ['MX']);
    for (const p of d.productos) {
      assert.deepEqual(p.variantes.map(v => v.talla), ['S', 'M', 'L', 'XL']);
      for (const v of p.variantes) { assert.equal(v.precio_centavos, 69900); if (p.id === 'playera-ranger') {
        assert.equal(v.motivo, 'agotado'); assert.equal(v.disponible, false); assert.equal(v.max, 0);
      } else assert.equal(v.sin_confirmar, true); }
    }
    ok('catálogo: 3 playeras × S/M/L/XL a $699 MXN, solo México');
  }
  {
    const { d } = await jsonDe(await pedir('/api/tienda/cotizar', { metodo: 'POST', cookie, cuerpo: { lineas: [
      { variante: 'playera-tony-s', cantidad: 1 }, { variante: 'playera-tony-m', cantidad: 1 }, { variante: 'playera-tony-s', cantidad: 1 }, { variante: 'playera-tazos-xl', cantidad: 1 },
    ] } }));
    assert.equal(d.lineas.length, 3); assert.equal(d.lineas[0].cantidad, 2);
    assert.equal(d.subtotal_centavos, 279600); assert.equal(d.envio_centavos, 10000); assert.equal(d.total_centavos, 289600);
    assert.match(d.aviso_envio, /sale aproximadamente 3 semanas después de que confirmemos el pago/);
    assert.match(d.aviso_envio, /tiempo de traslado depende de la paquetería/);
    ok('2 Tony S + 1 Tony M + 1 Tazos XL = MXN 2796 + MXN 100 envío = MXN 2896 (líneas por producto+talla)');
    assert.equal((await pedir('/api/tienda/cotizar', { metodo: 'POST', cookie, cuerpo: { lineas: [{ variante: 'playera-tony-m', cantidad: 11 }] } })).status, 400);
    for (const cantidad of [-1, 1.5, 0]) assert.equal((await pedir('/api/tienda/cotizar', { metodo: 'POST', cookie, cuerpo: { lineas: [{ variante: 'playera-tony-m', cantidad }] } })).status, 400);
    const { d: d3 } = await jsonDe(await pedir('/api/tienda/cotizar', { metodo: 'POST', cookie, cuerpo: { lineas: [{ variante: 'no-existe', cantidad: 1 }] } }));
    assert.equal(d3.problemas[0].motivo, 'no_disponible'); assert.equal(d3.total_centavos, 0);
    ok('cantidades 11, −1, 1.5 y 0 → 400; variante inexistente → problema y total 0');
  }
  // Mantener también las regresiones de pedidos históricos con su tarifa original.
  let historico = false;
  async function convertirHistorico(folio) {
    await db.query("update pedidos set moneda='usd', subtotal_centavos=(subtotal_centavos / 69900)*3500, envio_centavos=800, total_centavos=(subtotal_centavos / 69900)*3500 + 800 where folio=$1", [folio]);
    await db.query("update pedido_lineas set precio_unitario_centavos=3500, importe_centavos=cantidad*3500 where pedido_id=(select id from pedidos where folio=$1)", [folio]);
  }
  const crear = async (lineas, opts = {}) => {
    const resultado = await jsonDe(await pedir('/api/tienda/pedido', { metodo: 'POST', cookie, cuerpo: { lineas, cliente: opts.cliente || cliente }, base: opts.base, cab: opts.cab }));
    if (historico && resultado.r.status === 201) await convertirHistorico(resultado.d.folio);
    return resultado;
  };
  {
    const { r, d } = await jsonDe(await pedir('/api/tienda/pedido', { metodo: 'POST', cookie, cuerpo: { lineas: [{ variante: 'playera-tony-m', cantidad: 1 }], cliente: { nombre: '', email: 'x' } } }));
    assert.equal(r.status, 422); assert.ok(d.errores.nombre && d.errores.email && d.errores.calle && d.errores.pais);
    const { r: r2, d: d2 } = await crear([{ variante: 'playera-tony-m', cantidad: 1 }], { cliente: { ...cliente, direccion: { ...cliente.direccion, pais: 'México' } } });
    assert.equal(r2.status, 422); assert.ok(d2.errores.pais);
    ok('datos incompletos → 422 por campo; país debe ser código ISO (no texto libre)');
    const errorDe = async cambios => (await crear([{ variante: 'playera-tony-m', cantidad: 1 }], { cliente: { ...cliente, ...cambios, direccion: { ...cliente.direccion, ...(cambios.direccion || {}) } } })).d.errores || {};
    assert.ok((await errorDe({ telefono: '' })).telefono, 'teléfono obligatorio');
    assert.ok((await errorDe({ telefono: '12345' })).telefono, 'teléfono corto');
    assert.ok((await errorDe({ telefono: '55-ABCD-1234' })).telefono, 'teléfono con letras');
    assert.ok((await errorDe({ direccion: { cp: '6000' } })).cp, 'CP de México de 4 dígitos');
    assert.ok((await errorDe({ direccion: { calle: 'Reforma' } })).calle, 'calle sin número');
    assert.ok((await errorDe({ direccion: { colonia: '' } })).colonia, 'colonia obligatoria en México');
    assert.ok((await errorDe({ direccion: { pais: 'US', cp: '9021' } })).pais, 'destino extranjero');
    const total0 = (await db.query('select count(*)::int n from pedidos')).rows[0].n;
    const { r: rUs } = await crear([{ variante: 'playera-tony-m', cantidad: 1 }], { cliente: { ...cliente, telefono: '+1 (310) 555-0100', direccion: { calle: '100 Main St', colonia: '', ciudad: 'Los Angeles', estado: 'CA', cp: '90012-1234', pais: 'US' } } });
    assert.equal(rUs.status, 422); assert.equal((await db.query('select count(*)::int n from pedidos')).rows[0].n, total0);
    const { r: rSn } = await crear([{ variante: 'playera-tony-m', cantidad: 1 }], { cliente: { ...cliente, direccion: { ...cliente.direccion, calle: 'Camino Real S/N' } } });
    assert.equal(rSn.status, 201);
    ok('checkout exige teléfono (8–15 dígitos), calle con número o S/N, CP válido para el país y colonia solo en México');
  }
  {
    const ranger = ['s','m','l','xl'].map(t => ({ variante: 'playera-ranger-' + t, cantidad: 1 }));
    const { d } = await jsonDe(await pedir('/api/tienda/cotizar', { metodo: 'POST', cookie, cuerpo: { lineas: ranger } }));
    assert.equal(d.problemas.length, 4);
    assert.ok(d.problemas.every(l => l.motivo === 'agotado'));
    assert.equal(d.total_centavos, 0);
    assert.equal(d.aviso_envio, null);
    const antes = stripe.sesiones.length;
    assert.equal((await crear(ranger)).r.status, 409);
    assert.equal(stripe.sesiones.length, antes);
    ok('Ranger agotada en las cuatro tallas, incluida la demo, sin generar sesión de pago');
  }
  let pedido1;
  {
    const { r, d } = await crear([{ variante: 'playera-tony-m', cantidad: 2 }, { variante: 'playera-tazos-xl', cantidad: 1 }]);
    assert.equal(r.status, 201); assert.match(d.folio, /^TA-[A-Z0-9]{6}$/); assert.match(d.pagar_url, /checkout\.stripe\.test/);
    pedido1 = d;
    const s = stripe.sesiones.at(-1).f;
    assert.equal(stripe.sesiones.at(-1).version, '2026-11-18.endive');
    assert.deepEqual([...s].filter(([k]) => k.includes('payment_method_types')), [['allowed_payment_method_types[0]', 'card']]);
    assert.equal(s.get('branding_settings[display_name]'), 'Tony Aguirre');
    assert.equal(s.has('payment_intent_data[statement_descriptor]'), false);
    assert.equal(s.get('adaptive_pricing[enabled]'), 'false');
    assert.equal(s.get('shipping_options[0][shipping_rate_data][fixed_amount][currency]'), 'mxn');
    ok('Checkout solicita solo tarjeta con la versión de Stripe verificada en la tienda');
    assert.equal(s.get('mode'), 'payment'); assert.equal(s.get('line_items[0][price_data][unit_amount]'), '69900');
    assert.equal(s.get('line_items[0][quantity]'), '2'); assert.equal(s.get('line_items[0][price_data][currency]'), 'mxn');
    assert.equal(s.get('line_items[0][price_data][product_data][metadata][variante_id]'), 'playera-tony-m');
    assert.equal(s.get('shipping_options[0][shipping_rate_data][fixed_amount][amount]'), '10000');
    assert.match(s.get('custom_text[submit][message]'), /En una compra real, .*aproximadamente 3 semanas/);
    assert.equal(s.get('shipping_options[0][shipping_rate_data][delivery_estimate]'), null);
    ok('carrito y Stripe aclaran que las 3 semanas son para despachar y no para entregar');
    assert.equal(s.get('metadata[lineas]'), 'playera-tony-m:2,playera-tazos-xl:1');
    assert.match(stripe.sesiones.at(-1).idem, /^checkout-/);
    ok('pedido 201 → Stripe Checkout con precios del servidor, tallas y cantidades en metadata');
    const fila = await pedidoDe(d.folio);
    assert.equal(d.token, tokenEsperado(fila.id)); assert.equal(fila.token_hash, crypto.createHash('sha256').update(d.token).digest('hex'));
    const enBase = (await db.query(`select (select row_to_json(p)::text from pedidos p where id = $1) || coalesce((select string_agg(row_to_json(e)::text, '') from eventos_pasarela e), '') t`, [fila.id])).rows[0].t;
    assert.equal(enBase.includes(d.token), false);
    for (const k of ['success_url', 'cancel_url']) {
      const url = s.get(k); assert.equal(url.includes(d.token), false, k); assert.match(url, new RegExp(`/mi-pedido\\?f=${d.folio}&(regreso|cancelado)=1(?:#v=[a-f0-9]{64})?$`));
    }
    assert.equal(JSON.stringify([...s]).includes(d.token), false);
    ok('token del pedido = HMAC del id con PEDIDOS_CLAVE; la base solo guarda su SHA-256 y Stripe nunca lo recibe (regreso solo con folio)');
    const rv = await estado(d.folio, d.token);
    assert.equal(rv.status, 200); assert.equal(rv.headers.get('cache-control'), 'no-store'); assert.equal(rv.headers.get('referrer-policy'), 'no-referrer');
    const v = (await rv.json()).pedido;
    assert.equal(v.pago.estado, 'pendiente_pago'); assert.equal(v.total_centavos, 3 * 69900 + 10000); assert.equal(v.comprobante_enviado, false); assert.equal(v.pagar_url, null); assert.equal(v.envio, null);
    assert.deepEqual(v.lineas.map(l => [l.producto, l.talla, l.cantidad]).sort(), [['Playera Tazos', 'XL', 1], ['Playera Tony', 'M', 2]].sort());
    const plano = JSON.stringify(v);
    for (const secreto of [cliente.email, cliente.telefono, cliente.direccion.calle, cliente.direccion.colonia, cliente.direccion.cp, d.token, fila.id]) assert.equal(plano.includes(secreto), false, secreto);
    assert.match(v.correo, /^a•+@prueba\.test$/);
    for (const t of ['otro', d.token.slice(0, -1) + (d.token.endsWith('A') ? 'B' : 'A'), '', 'x'.repeat(200)]) assert.equal((await estado(d.folio, t)).status, 404);
    assert.equal((await estado('TA-ZZZZZZ', d.token)).status, 404);
    assert.equal((await estado(d.folio, d.token, { origen: '' })).status, 403);
    assert.equal((await pedir('/api/pedido/estado?f=' + d.folio)).status, 405);
    ok('estado del pedido sin cookie y con la tienda cerrada: no-store, sin calle/teléfono/correo completo; token ajeno, alterado o de otro folio → 404');
  }

  async function prepararAutorizacion({ d, r }, base = BASE, cambio = () => {}) {
    const p = await pedidoDe(d.folio), live = p.modo === 'real', importe = p.total_centavos;
    const form = stripe.sesiones.find(s => s.f.get('client_reference_id') === p.id).f;
    assert.equal(form.get('payment_intent_data[capture_method]'), 'manual');
    assert.equal(form.get('payment_intent_data[shipping][address][country]'), 'MX');
    assert.equal(form.get('billing_address_collection'), 'required');
    assert.equal(form.get('automatic_tax[enabled]'), 'false');
    assert.equal(form.get('allow_promotion_codes'), 'false');
    assert.equal([...form].filter(([k]) => k.startsWith('shipping_options') && k.endsWith('[amount]')).length, 1);
    const v = new URL(form.get('success_url')).hash.slice(3);
    const metadata = { pedido_id: p.id, folio: p.folio, origen: 'MX', politica: 'tony_mx_v1', tienda: 'tony_aguirre' };
    const dir = () => ({ address: { country: 'MX' } });
    const basePago = { livemode: live, currency: 'mxn', amount: importe };
    const id = 'pi_' + p.folio;
    const s = stripe.estados[p.pasarela_sesion] = {
      status: 'complete', mode: 'payment', client_reference_id: p.id, metadata, livemode: live, currency: 'mxn',
      amount_total: importe, amount_subtotal: importe - 10000, customer_details: dir(),
      total_details: { amount_shipping: 10000, amount_tax: 0, amount_discount: 0 },
      payment_intent: { id, metadata: { ...metadata }, ...basePago, status: 'requires_capture', capture_method: 'manual',
        amount_capturable: importe, shipping: dir(), payment_method: { type: 'card', id: 'pm_1', livemode: live,
          billing_details: dir(), card: { country: 'MX' } }, latest_charge: { ...basePago,
          payment_method_details: { type: 'card', card: { country: 'MX' } }, billing_details: dir(),
          payment_method: 'pm_1', payment_intent: id, captured: false } },
    };
    cambio(s, s.payment_intent);
    return async (pais = 'MX', conCookie = true, firma = v) => jsonDe(await estado(d.folio, d.token, { base,
      cookie: conCookie ? r.headers.get('set-cookie').split(';')[0] : '', cuerpo: { f: d.folio, t: d.token, v: firma },
      cab: { 'x-vercel-ip-country': pais } }));
  }
  // Configuración de la tienda anterior y migración en la base efímera.
  {
    const { activarTarifa } = await import('../api/_lib/tarifa.js');
    const antes = (await db.query('select id,stock from variantes order by id')).rows;
    const anterior = await pedidoDe(pedido1.folio);
    await db.query('begin');
    try {
      await db.query("update ajustes set clave='tienda', valor=$1 where clave='tienda_mx_v1'", [{ moneda:'usd', envio_centavos:800, paises_envio:['US','MX'] }]);
      await db.query("update variantes set precio_centavos=3500");
      await activarTarifa(db); await activarTarifa(db);
      assert.deepEqual((await db.query('select id,stock from variantes order by id')).rows, antes);
      assert.equal((await db.query("select 1 from ajustes where clave='tienda'")).rowCount, 0);
      assert.equal((await db.query("select 1 from variantes where precio_centavos=69900")).rowCount, 12);
      assert.deepEqual(await pedidoDe(pedido1.folio), anterior);
    } finally { await db.query('rollback'); }
    ok('el corte de tarifa es idempotente, inhabilita enlaces antiguos y respeta stock y pedidos');
  }
  const pieza = [{ variante: 'playera-tony-m', cantidad: 1, precio_centavos: 1 }];
  for (const pais of ['US', 'CA', '']) {
    const nAntes = stripe.sesiones.length;
    assert.equal((await crear(pieza, { cab: { 'x-vercel-ip-country': pais, 'cf-ipcountry': 'MX' } })).r.status, 403);
    assert.equal((await crear(pieza, { cliente: { ...cliente, direccion: { ...cliente.direccion, pais } } })).r.status, 422);
    assert.equal(stripe.sesiones.length, nAntes);
  }
  ok('EE. UU., Canadá y país desconocido bloqueados antes de Stripe por origen o destino');
  {
    const compra = await crear(pieza), r = await prepararAutorizacion(compra);
    const p = await pedidoDe(compra.d.folio);
    assert.equal((await webhook('checkout.session.completed',sesionPagada(p))).d.resultado, 'esperando_captura_mx');
    assert.equal((await r('MX', false)).r.status, 403);
    assert.equal((await r('MX', true, 'invalida')).r.status, 403);
    assert.equal(stripe.operaciones.length, 0);
    for (let i = 0; i < 2; i++) {
      const v = (await r()).d.pedido;
      assert.deepEqual([v.pago.estado, v.moneda, v.subtotal_centavos, v.envio_centavos, v.total_centavos],
        ['pagado', 'mxn', 69900, 10000, 79900]);
    }
    assert.deepEqual(stripe.operaciones, ['capture']);
    ok('México pasa una sola vez por 799 MXN; enlace reenviado, webhook y firma ajena no capturan');
  }
  for (const pais of ['US','CA',undefined]) {
    for (const cambio of [
      (s, pi) => { pi.payment_method.card.country = pais; },
      (s, pi) => { pi.latest_charge.payment_method_details.card.country = pais; },
      (s, pi) => { pi.payment_method.billing_details.address.country = pais; },
      (s, pi) => { pi.shipping.address.country = pais; },
      s => { s.customer_details.address.country = pais; },
      (s, pi) => { pi.latest_charge.billing_details.address.country = pais; },
      s => { s.total_details.amount_shipping = 20000; },
      (s, pi) => { pi.amount = 1; },
      null,
    ]) {
      const r = await prepararAutorizacion(await crear(pieza), BASE, cambio || (() => {}));
      assert.equal((await r(cambio ? 'MX' : pais || '')).d.pedido.pago.estado, 'cancelado');
      assert.equal(stripe.operaciones.at(-1), 'cancel');
    }
  }
  assert.equal(stripe.operaciones.filter(x => x === 'capture').length, 1);
  ok('EE. UU., Canadá y datos ausentes en tarjeta, facturación, envío y regreso, o cargos alterados: cancelación sin captura');

  await convertirHistorico(pedido1.folio);
  historico = true;
  {
    const { d } = await crear([{ variante:'playera-tony-m', cantidad: 1 }]);
    const p = await pedidoDe(d.folio), n = resend.llamadas.length;
    assert.equal((await notificarSandbox(p, { clave: WHSEC })).r.status, 400);
    assert.equal((await notificarSandbox(p, { live: true })).r.status, 400);
    assert.equal((await notificarSandbox(p, { sesion: { livemode: true } })).r.status, 400);
    assert.equal((await notificarSandbox(p, { sesion: { id: 'otra' } })).d.resultado, 'ignorado');
    await db.query("update pedidos set email='otro@prueba.test' where id=$1", [p.id]);
    assert.equal((await notificarSandbox(p)).d.resultado, 'ignorado');
    assert.equal((await pedidoDe(d.folio)).estado, 'pendiente_pago');
    assert.equal(resend.llamadas.length, n);
    ok('el endpoint de pruebas exige clave propia, modo de prueba, sesión y destinatario autorizado');
    await db.query('update pedidos set email=$1 where id=$2',[p.email, p.id]);
    assert.equal((await notificarSandbox(p)).d.resultado, 'pagado');
    assert.equal((await notificarSandbox(p)).d.resultado, 'duplicado');
    assert.equal(resend.llamadas.length, n + 1);
    assert.ok(resend.llamadas.at(-1).asunto.startsWith('[Prueba sin cobro]'));
    ok('prueba verificada: una sola confirmación aunque Stripe repita el aviso');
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
    const vista = { pedido: await vistaDe(d.folio, d.token) };
    assert.equal(w.d.resultado, 'en_revision'); assert.equal(ahora.estado, 'en_revision'); assert.ok(ahora.requiere_revision);
    assert.equal(ahora.pagado_en, null); assert.equal(resend.llamadas.length, antes);
    assert.equal(vista.pedido.pago.texto, 'Pago en revisión'); assert.equal(vista.pedido.pagar_url, null); assert.equal(vista.pedido.envio, null);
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
    const v = { pedido: await vistaDe(pedido1.folio, pedido1.token) };
    assert.equal(v.pedido.pago.estado, 'pagado'); assert.equal(v.pedido.pagar_url, null); assert.equal(v.pedido.envio.estado, 'pendiente'); assert.equal(v.pedido.comprobante_enviado, true); assert.deepEqual(v.pedido.envio.registro, []);
    ok('pago que cuadra → pagado con un solo correo; evento duplicado y aviso repetido no duplican nada');
    const crudo = resend.llamadas.at(-1);
    const m = { ...crudo, html: crudo.html.replace(/\u00a0/g, ' '), texto: crudo.texto.replace(/\u00a0/g, ' ') };
    assert.equal(m.para, cliente.email); assert.equal(m.idem, `pedidos-${p.id}`);
    assert.ok(m.asunto.startsWith('[Prueba sin cobro]') && m.html.includes('Simulación sin cobro ni envío.'));
    const aviso = v.pedido.envio.aviso_envio;
    assert.match(aviso, /aproximadamente 3 semanas/);
    assert.ok(m.html.includes(aviso) && m.texto.includes(aviso));
    ok('el aviso de preparación coincide en la confirmación HTML, el texto y el seguimiento');
    const e = enlaceDe(m.texto);
    assert.deepEqual([e.f, e.t], [pedido1.folio, tokenEsperado(p.id)]);
    assert.ok(m.html.includes(`href="https://tonyaguirre.com.mx/mi-pedido#f=${pedido1.folio}&amp;t=${e.t}"`));
    for (const t of ['Ver estado de mi pedido', 'Pago <span', 'recibido', `Pedido ${pedido1.folio}`, 'Playera Tony', 'Talla M · 2 × USD', 'Playera Tazos', 'Talla XL · 1 × USD',
      'Subtotal', 'USD 105.00', 'Envío', 'USD 8.00', 'Total', 'USD 113.00', 'Calle 1', 'Modo prueba', 'Si el botón no abre', '<!--[if mso]>', 'logo.jpg', 'tazos.jpg']) assert.ok(m.html.includes(t), t);
    for (const t of ['Ver estado de mi pedido: https://tonyaguirre.com.mx/mi-pedido#f=', '- Playera Tony · Talla M · 2 × USD 35.00 = USD 70.00', 'Total: USD 113.00', 'Envío: USD 8.00']) assert.ok(m.texto.includes(t), t);
    assert.doesNotMatch(m.html + m.texto, /te avisaremos|te notificaremos|recibirás un correo|localhost|\.webp/i);
    for (const img of m.html.match(/<img [^>]*>/g)) { assert.match(img, /src="https:\/\/tonyaguirre\.com\.mx\//); assert.match(img, /alt="/); }
    assert.equal((await vistaDe(e.f, e.t)).pago.estado, 'pagado');
    ok('correo de pago: botón «Ver estado de mi pedido» + URL en texto del dominio oficial que abre el pedido; desglose de tallas, cantidades, envío y total; sin prometer avisos');
    const r303 = await pedir(`/pedido?f=${pedido1.folio}&t=${pedido1.token}`);
    assert.equal(r303.status, 303); assert.equal(r303.headers.get('location'), `/mi-pedido#f=${pedido1.folio}&t=${pedido1.token}`); assert.equal(r303.headers.get('referrer-policy'), 'no-referrer');
    for (const ruta of ['/pedido', `/pedido?f=${pedido1.folio}`, `/pedido?f=${pedido1.folio}&t=malo`, '/pedido.html']) {
      const r = await pedir(ruta); assert.equal(r.status, 302, ruta); assert.equal(r.headers.get('location'), '/', ruta);
    }
    const pg = await pedir('/mi-pedido');
    assert.equal(pg.status, 200); const html = await pg.text();
    assert.equal(pg.headers.get('cache-control'), 'no-store'); assert.equal(pg.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(pg.headers.get('x-robots-tag'), 'noindex, nofollow'); assert.match(pg.headers.get('content-security-policy'), /connect-src 'self'/);
    assert.match(html, /location\.replace\('\/'\)/); assert.match(html, /\/api\/pedido\/estado/); assert.doesNotMatch(html, /catalogo|Continuar al pago|merch/i);
    ok('/pedido sin autorización → landing; enlace antiguo válido → /mi-pedido con datos en el fragmento; /mi-pedido no-store, noindex, CSP y sin tienda');
  }
  {
    const antes = resend.llamadas.length;
    await db.query(`update pedidos set correo_estado = 'fallido', correo_intentos = 1 where estado = 'en_revision'`);
    const c = await cron();
    assert.deepEqual(c.pedidos, {}); assert.equal(resend.llamadas.length, antes);
    ok('cron no envía correo de pedido a pedidos en revisión (solo pagados y validados)');
  }

  console.log('Reintento del correo de pago');
  {
    const { d } = await crear([{ variante: 'playera-tony-s', cantidad: 1 }, { variante: 'playera-tony-xl', cantidad: 3 }]);
    const p = await pedidoDe(d.folio);
    const antes = resend.llamadas.length;
    resend.fallar = true;
    assert.equal((await webhook('checkout.session.completed', sesionPagada(p))).d.resultado, 'pagado');
    resend.fallar = false;
    assert.equal((await pedidoDe(d.folio)).correo_estado, 'fallido');
    const c = await cron();
    assert.equal(c.pedidos.enviado, 1);
    const intentos = resend.llamadas.slice(antes);
    assert.equal(intentos.length, 2); assert.deepEqual(intentos.map(x => x.idem), [`pedidos-${p.id}`, `pedidos-${p.id}`]);
    assert.equal(enlaceDe(intentos[0].texto).url, enlaceDe(intentos[1].texto).url);
    assert.equal((await vistaDe(d.folio, enlaceDe(intentos[1].texto).t)).pago.estado, 'pagado');
    assert.match(intentos[1].texto.replace(/\u00a0/g, ' '), /Talla XL · 3 × USD 35\.00 = USD 105\.00/);
    assert.deepEqual((await cron()).pedidos, {}); assert.equal(resend.llamadas.length, antes + 2);
    const row = await pedidoDe(d.folio); assert.equal(row.correo_estado, 'enviado'); assert.doesNotMatch(row.correo_error || '', /@/);
    ok('Resend cae: el pago queda confirmado; el cron reenvía con la misma clave de idempotencia y el mismo enlace firmado; no hay tercer envío');
  }

  console.log('Preparación y envío (administración)');
  {
    const folio = pedido1.folio, token = pedido1.token;
    const post = (cuerpo, opts) => admin('/api/admin/envio', { metodo: 'POST', cuerpo: { folio, ...cuerpo }, ...opts });
    assert.equal((await pedir('/api/admin/envio', { metodo: 'POST', cuerpo: { folio, estado: 'preparando' } })).status, 401);
    assert.equal((await pedir('/api/admin/envio', { cab: { authorization: 'Bearer otra' } })).status, 401);
    const pendiente = (await crear([{ variante: 'playera-tony-m', cantidad: 1 }])).d;
    assert.equal((await post({ folio: pendiente.folio, estado: 'preparando' })).status, 409);
    const enRevision = (await db.query(`select folio from pedidos where estado = 'en_revision' limit 1`)).rows[0].folio;
    assert.equal((await post({ folio: enRevision, estado: 'preparando' })).status, 409);
    assert.equal((await post({ estado: 'perdido' })).status, 422);
    assert.ok((await jsonDe(await post({ estado: 'enviado' }))).d.errores.paqueteria);
    assert.ok((await jsonDe(await post({ estado: 'enviado', paqueteria: 'DHL', rastreo_url: 'http://x.test' }))).d.errores.rastreo_url);
    assert.equal((await post({ folio: 'TA-ZZZZZZ', estado: 'preparando' })).status, 404);
    assert.equal((await vistaDe(folio, token)).envio.estado, 'pendiente');
    ok('envío admin: sin ADMIN_KEY → 401; pedido sin pagar o en revisión → 409; etapa, paquetería o URL inválidas → 422; nada cambia');
    const r1 = await jsonDe(await post({ estado: 'preparando', nota: 'Empacado' }));
    assert.equal(r1.r.status, 200); assert.equal(r1.d.pedido.envio.estado, 'preparando');
    let v = await vistaDe(folio, token);
    assert.equal(v.envio.estado, 'preparando'); assert.deepEqual(v.envio.registro.map(x => x.clave), ['preparando']); assert.equal(v.envio.guia, null);
    assert.match(v.envio.aviso_envio, /aproximadamente 3 semanas/);
    await post({ estado: 'enviado', paqueteria: 'DHL Express', guia: '1234 5678 90', rastreo_url: 'https://www.dhl.com/mx-es/home/rastreo.html?tracking-id=1234567890' });
    v = await vistaDe(folio, token);
    assert.deepEqual([v.envio.estado, v.envio.paqueteria, v.envio.guia], ['enviado', 'DHL Express', '1234 5678 90']); assert.match(v.envio.rastreo_url, /^https:\/\/www\.dhl\.com/);
    assert.deepEqual(v.envio.registro.map(x => x.clave), ['preparando', 'enviado']);
    assert.equal(v.envio.aviso_envio, null);
    const correos = resend.llamadas.length;
    assert.equal((await post({ estado: 'preparando' })).status, 409);
    const rc = await jsonDe(await post({ estado: 'preparando', corregir: true }));
    assert.equal(rc.d.pedido.envio.estado, 'preparando'); assert.equal(rc.d.pedido.envio.enviado_en, null);
    v = await vistaDe(folio, token); assert.deepEqual(v.envio.registro.map(x => x.clave), ['preparando']); assert.equal(v.envio.guia, null);
    await post({ estado: 'entregado', paqueteria: 'DHL Express', guia: '1234567890' });
    v = await vistaDe(folio, token); assert.deepEqual(v.envio.registro.map(x => x.clave), ['preparando', 'enviado', 'entregado']); assert.equal(v.envio.guia, '1234567890');
    assert.equal(v.envio.aviso_envio, null);
    ok('el aviso desaparece en cuanto la paquetería recibe el pedido');
    assert.equal(resend.llamadas.length, correos);
    const hist = (await db.query('select h.estado from pedido_envio_historial h join pedidos p on p.id = h.pedido_id where p.folio = $1 order by h.id', [folio])).rows.map(x => x.estado);
    assert.deepEqual(hist, ['preparando', 'enviado', 'preparando', 'entregado']);
    ok('preparando → enviado (paquetería, guía y rastreo) → corrección explícita → entregado: el comprador ve solo etapas registradas con fecha; historial guardado; sin correos');
    const lista = (await jsonDe(await admin('/api/admin/envio'))).d.pedidos;
    assert.deepEqual(lista, []);
    const pruebas = (await jsonDe(await admin('/api/admin/envio?modo=prueba'))).d.pedidos;
    assert.ok(pruebas.length >= 1 && pruebas.every(x => x.modo === 'prueba'));
    assert.equal(pruebas.some(x => x.folio === folio), false);
    assert.equal(JSON.stringify(pruebas).includes('@'), false);
    assert.equal((await admin('/api/admin/envio?modo=todos')).status, 422);
    ok('los pagos de prueba no aparecen en la cola real de envíos');
    const det = (await jsonDe(await admin(`/api/admin/envio?folio=${folio}`))).d.pedido;
    assert.equal(det.cliente.direccion.calle, 'Calle 1'); assert.equal(det.cliente.telefono, cliente.telefono); assert.equal(det.historial.length, 4);
    ok('admin: lista de pagados por entregar sin datos personales; detalle por folio con dirección y teléfono para surtir');
  }

  console.log('Cobertura de envío');
  {
    await cobertura(['MX']);
    const { d } = await jsonDe(await pedir('/api/tienda/catalogo', { cookie }));
    assert.equal(d.cobertura_definida, true); assert.deepEqual(d.paises_envio, ['MX']);
    const { r, d: e } = await crear([{ variante: 'playera-tony-m', cantidad: 1 }], { cliente: { ...cliente, direccion: { ...cliente.direccion, pais: 'US' } } });
    assert.equal(r.status, 422); assert.match(e.errores.pais, /Solo enviamos a México/);
    assert.equal((await crear([{ variante: 'playera-tony-m', cantidad: 1 }])).r.status, 201);
    ok('con cobertura ["MX"]: dirección en US → 422; en MX → 201');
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
    assert.ok(vs.filter(v => v.id !== 'playera-tazos-s' && !v.id.startsWith('playera-ranger-')).every(v => !v.disponible && v.motivo === 'stock_sin_confirmar'));
    assert.equal(vs.find(v => v.id === 'playera-tazos-s').disponible, true);
    assert.equal((await crear([{ variante: 'playera-tony-m', cantidad: 1 }], { base: BASE_REAL })).r.status, 409);
    await db.query("update variantes set stock=200 where producto_id='playera-ranger'");
    const mixto = [{variante:'playera-ranger-m',cantidad:1}, {variante:'playera-tazos-s',cantidad:1}];
    assert.equal((await crear(mixto, {base:BASE_REAL})).r.status, 409);
    assert.equal(await stockDe('playera-tazos-s'), 1);
    assert.equal(await stockDe('playera-ranger-m'), 200);
    ok('Ranger no se puede apartar aunque tenga existencias antiguas o aparezca en un carrito mixto');
    ok('real: existencias sin confirmar no se venden (409); solo la variante con stock confirmado');
    assert.equal((await crear([{ variante: 'playera-tazos-s', cantidad: 2 }], { base: BASE_REAL })).r.status, 409);
    const { r: r3, d: real1 } = await crear([{ variante: 'playera-tazos-s', cantidad: 1 }], { base: BASE_REAL });
    assert.equal(r3.status, 201); assert.equal(await stockDe('playera-tazos-s'), 0);
    assert.match(stripe.sesiones.at(-1).clave, /sk_live_simulada/);
    assert.equal((await crear([{ variante: 'playera-tazos-s', cantidad: 1 }], { base: BASE_REAL })).r.status, 409);
    ok('real: reserva atómica (pide 2 con 1 → 409; aparta 1 → stock 0; el siguiente → 409)');
    const pr = await pedidoDe(real1.folio);
    assert.equal((await notificarSandbox(pr)).d.resultado, 'ignorado');
    assert.equal((await pedidoDe(real1.folio)).estado, 'pendiente_pago');
    ok('un aviso del sandbox no altera un pedido real aun con folio y sesión coincidentes');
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

  console.log('Tienda abierta al público');
  {
    const { faltantesCompra } = await import('../api/_lib/tienda.js');
    const guardado = { ...process.env };
    const con = (env, publico, p) => { for (const k of ['PEDIDOS_CLAVE', 'STRIPE_WEBHOOK_SECRET', 'CORREO_ACTIVO', 'CORREO_REMITENTE', 'RESEND_API_KEY', 'CORREO_SOLO_A']) delete process.env[k]; Object.assign(process.env, env); return faltantesCompra({ publico, pasarela: p }); };
    const completo = { PEDIDOS_CLAVE, STRIPE_WEBHOOK_SECRET: 'whsec_x', CORREO_ACTIVO: '1', CORREO_REMITENTE: 'Tony <compra@tonyaguirre.com.mx>', RESEND_API_KEY: 're_x' };
    const live = { disponible: true, modo: 'real' }, test = { disponible: true, modo: 'prueba' };
    assert.deepEqual(con(completo, true, live), []);
    const { pasarela } = await import('../api/_lib/stripe.js');
    assert.ok(con({ ...completo, MERCH_ESTADO: 'cerrada' }, false, live).includes('apertura de ventas'));
    process.env.STRIPE_SECRET_KEY = 'rk_live_simulada';
    process.env.PAGOS_REALES = '1';
    process.env.VERCEL_ENV = 'preview';
    assert.equal(pasarela().disponible, false);
    assert.ok(con(completo, false, pasarela()).includes('clave de prueba para este entorno'));
    process.env.STRIPE_SECRET_KEY = 'rk_test_simulada';
    assert.equal(pasarela().disponible, true);
    assert.equal(pasarela().modo, 'prueba');
    process.env.STRIPE_SECRET_KEY = 'pk_test_incorrecta';
    assert.equal(pasarela().disponible, false);
    ok('las vistas previas no pueden usar claves live de Vercel ni cobrar con Merch cerrada');
    for (const k of ['STRIPE_SECRET_KEY', 'PAGOS_REALES', 'VERCEL_ENV', 'MERCH_ESTADO']) {
      if (guardado[k] === undefined) delete process.env[k];
      else process.env[k] = guardado[k];
    }
    assert.ok(con({ ...completo, PEDIDOS_CLAVE: 'corta' }, true, live).includes('PEDIDOS_CLAVE'));
    assert.ok(con({ ...completo, PEDIDOS_CLAVE: '' }, false, test).includes('PEDIDOS_CLAVE'));
    assert.ok(con({ ...completo, STRIPE_WEBHOOK_SECRET: '' }, true, live).includes('STRIPE_WEBHOOK_SECRET'));
    assert.ok(con({ ...completo, STRIPE_WEBHOOK_SECRET: '' }, false, live).includes('STRIPE_WEBHOOK_SECRET'));
    assert.match(con(completo, true, test).join(), /clave de prueba/);
    assert.ok(con(completo, true, { disponible: false, modo: 'prueba', motivo: 'sin_clave' }).includes('STRIPE_SECRET_KEY'));
    assert.ok(con(completo, true, { disponible: false, modo: 'real', motivo: 'live_bloqueada' }).includes('PAGOS_REALES'));
    assert.match(con({ ...completo, CORREO_SOLO_A: 'hola@tonyaguirre.com.mx' }, true, live).join(), /CORREO_SOLO_A/);
    assert.match(con({ ...completo, CORREO_ACTIVO: '0' }, true, live).join(), /correo/);
    assert.deepEqual(con({ PEDIDOS_CLAVE }, false, test), []);
    for (const k of Object.keys(process.env)) if (!(k in guardado)) delete process.env[k];
    Object.assign(process.env, guardado);
    ok('requisitos: público exige clave live + PAGOS_REALES, webhook, PEDIDOS_CLAVE y correo sin restricción; la prueba privada solo PEDIDOS_CLAVE');

    const srvPub = await arrancar(P_PUB, { MERCH_ESTADO: 'abierta', DROP_AT: '2020-01-01T00:00:00Z', STRIPE_SECRET_KEY: 'sk_test_local' });
    const srvPubReal = await arrancar(P_PUB_REAL, { MERCH_ESTADO: 'abierta', DROP_AT: '2020-01-01T00:00:00Z', STRIPE_SECRET_KEY: 'sk_live_simulada', PAGOS_REALES: '1', CORREO_SOLO_A: '' });
    try {
      const PUB = `http://localhost:${P_PUB}`, PUB_REAL = `http://localhost:${P_PUB_REAL}`;
      await cobertura(['MX']); await db.query(`update variantes set stock = 2 where id = 'playera-tazos-m'`);
      assert.equal((await jsonDe(await pedir('/api/config', {base: PUB}))).d.venta, false);
      assert.equal((await jsonDe(await pedir('/api/config', {base: PUB_REAL}))).d.venta, true);
      ok('la landing solo ofrece el enlace de compra al habilitar el pago real y el correo');
      const cat = (await jsonDe(await pedir('/api/tienda/catalogo', { base: PUB }))).d;
      assert.equal(cat.compra_disponible, false); assert.equal(cat.vista_previa, false); assert.equal('faltan' in cat, false);
      const antes = (await db.query('select count(*)::int n from pedidos')).rows[0].n;
      const { r, d } = await jsonDe(await pedir('/api/tienda/pedido', { base: PUB, metodo: 'POST', cuerpo: { lineas: [{ variante: 'playera-tazos-m', cantidad: 1 }], cliente } }));
      assert.equal(r.status, 503); assert.equal(d.error, 'tienda_no_lista'); assert.equal('faltan' in d, false);
      assert.equal((await db.query('select count(*)::int n from pedidos')).rows[0].n, antes); assert.equal(await stockDe('playera-tazos-m'), 2);
      const prev = await jsonDe(await pedir('/api/tienda/pedido', { base: PUB, metodo: 'POST', cookie, cuerpo: { lineas: [{ variante: 'playera-tazos-m', cantidad: 1 }], cliente } }));
      assert.equal(prev.r.status, 201); assert.equal(await stockDe('playera-tazos-m'), 2);
      assert.equal((await jsonDe(await pedir('/api/tienda/catalogo', { base: PUB, cookie }))).d.vista_previa, true);
      ok('Merch abierta con clave de prueba: el público no compra ni aparta (503, 0 pedidos); la prueba privada sigue funcionando sin tocar stock');
      const real = await jsonDe(await pedir('/api/tienda/pedido', { base: PUB_REAL, metodo: 'POST', cuerpo: { lineas: [{ variante: 'playera-tazos-m', cantidad: 2 }], cliente } }));
      assert.equal(real.r.status, 201); assert.equal(await stockDe('playera-tazos-m'), 0);
      assert.equal((await pedir('/api/tienda/pedido', { base: PUB_REAL, metodo: 'POST', cuerpo: { lineas: [{ variante: 'playera-tazos-m', cantidad: 1 }], cliente } })).status, 409);
      const pr = await pedidoDe(real.d.folio);
      const plazoReal = stripe.sesiones.at(-1).f.get('custom_text[submit][message]').split('confirmar el pago. ').pop();
      assert.match(plazoReal, /^Tu pedido saldrá aproximadamente 3 semanas después de que confirmemos el pago/);
      const n0 = resend.llamadas.length;
      assert.equal((await webhook('checkout.session.completed', sesionPagada(pr), { livemode: true })).d.resultado, 'esperando_captura_mx');
      const regreso = await prepararAutorizacion(real, PUB_REAL);
      assert.equal((await regreso()).d.pedido.pago.estado, 'pagado');
      assert.match(resend.llamadas.at(-1).texto, /Total: \$1,498 MXN/);
      const m = resend.llamadas.at(-1); assert.equal(resend.llamadas.length, n0 + 1); assert.doesNotMatch(m.html, /Modo prueba/);
      assert.equal((await vistaDe(real.d.folio, enlaceDe(m.texto).t)).pago.estado, 'pagado');
      assert.equal(m.asunto, `Pago recibido · pedido ${real.d.folio}`);
      assert.ok(m.html.includes(plazoReal) && m.texto.includes(plazoReal));
      assert.equal((await vistaDe(real.d.folio, enlaceDe(m.texto).t)).envio.aviso_envio, plazoReal);
      const reales = (await jsonDe(await admin('/api/admin/envio'))).d.pedidos;
      assert.ok(reales.some(x => x.folio === real.d.folio) && reales.every(x => x.modo === 'real'));
      assert.ok(!JSON.stringify(reales).includes('@'));
      ok('los pedidos reales pagados sí aparecen para surtir, sin etiquetas de prueba');
      ok('Merch abierta con configuración completa: compra pública real, stock apartado, 409 al agotarse, pago confirmado y correo con su enlace');
      await db.query(`update variantes set stock = null`); await cobertura(null);
    } finally { srvPub.kill(); srvPubReal.kill(); }
    const lista = await jsonDe(await admin('/api/admin/tienda'));
    assert.equal(lista.r.status, 200); assert.equal(lista.d.lista_para_publico, false); assert.equal(lista.d.migracion_envio, true);
    assert.match(lista.d.faltan.join(), /clave de prueba/); assert.match(lista.d.faltan.join(), /cobertura_sin_definir/); assert.match(lista.d.faltan.join(), /existencias/);
    assert.equal(JSON.stringify(lista.d).includes('sk_test'), false);
    assert.equal((await pedir('/api/admin/tienda')).status, 401);
    ok('GET /api/admin/tienda (ADMIN_KEY) dice qué falta para vender, sin mostrar secretos');
  }

  console.log('Conciliación del cron');
  {
    await cobertura(['MX']);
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
