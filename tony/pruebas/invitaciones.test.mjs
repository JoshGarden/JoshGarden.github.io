import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aleatorio, cookieInvitacion, cookiePreview, esPreview, exigirTienda, merchAbierta, sha256, tipoInvitacion } from '../api/_lib/seguridad.js';
import { pasarela } from '../api/_lib/stripe.js';
import { faltantesCompra } from '../api/_lib/tienda.js';
import { POST } from '../api/tienda/invitacion.js';
import { GET as config } from '../api/config.js';

const dominio = 'https://tonyaguirre.com.mx';
const drop = Date.parse('2026-12-18T19:00:00-06:00');
function preparar(t) {
  const prev = { ...process.env };
  t.after(() => { process.env = prev; });
  t.mock.method(Date, 'now', () => drop - 60000);
  const codigo = aleatorio(24);
  Object.assign(process.env, {
    MERCH_ESTADO:'abierta', DROP_AT:new Date(drop).toISOString(), VERCEL_ENV:'production',
    PREVIEW_KEY:aleatorio(), INVITACIONES_DROP_SHA256:sha256(codigo), PAGOS_REALES:'1',
    STRIPE_SECRET_KEY:'rk_live_simulada', STRIPE_WEBHOOK_SECRET:'local', PEDIDOS_CLAVE:aleatorio(32),
    CORREO_ACTIVO:'1', RESEND_API_KEY:'local', CORREO_REMITENTE:'test@example.invalid', CORREO_SOLO_A:'',
  });
  return codigo;
}
const con = v => new Request(dominio + '/merch', {headers:{cookie:v.split(';')[0]}});
const canje = (codigo, origin = dominio) => new Request(dominio + '/api/tienda/invitacion', {
  method:'POST', body:JSON.stringify({ codigo }), headers:{origin,'content-type':'application/json'},
});

test('la invitación habilita solo a su portador y nunca cambia el contador público', async t => {
  const codigo = preparar(t);
  const r = await POST(canje(codigo));
  assert.equal(r.status,200);
  const cookie = r.headers.get('set-cookie');
  assert.match(cookie,/^__Host-tony-drop=.*; Path=\/; Max-Age=60; HttpOnly; Secure; SameSite=Lax$/);
  assert.ok(!cookie.includes(codigo));
  const req = con(cookie);
  assert.equal(exigirTienda(req),'real');
  assert.equal(esPreview(req),false);
  assert.equal(merchAbierta(),false);
  assert.equal((await config(req).json()).venta,false);
  assert.equal((await POST(canje(codigo,'https://otro.example'))).status,403);
  for (const url of ['/merch','/merch?utm_source=equipo&acceso=1','/api/tienda/pedido']) {
    assert.throws(() => exigirTienda(new Request(dominio + url)), /todavía no abre/);
  }
});

test('una firma editada, una cookie vieja, un código revocado o un cambio de entorno no dan permiso de cobro', t => {
  const codigo = preparar(t);
  const cookie = cookieInvitacion(codigo);
  const req = con(cookie);
  assert.equal(cookieInvitacion(aleatorio()),null);
  assert.equal(cookieInvitacion(sha256(codigo)),null);
  assert.equal(tipoInvitacion(con(cookiePreview())),null);
  assert.equal(tipoInvitacion(con(cookie.replace(/\.[a-f0-9]{64}/, '.'+'a'.repeat(64)))),null);
  assert.equal(tipoInvitacion(con('__Host-tony-drop=%zz')),null);
  process.env.MERCH_ESTADO = 'cerrada';
  assert.equal(tipoInvitacion(req),null);
  process.env.VERCEL_ENV = 'preview';
  assert.equal(tipoInvitacion(req),null);
  assert.equal(tipoInvitacion(con(cookieInvitacion(codigo))),'prueba');
  process.env.MERCH_ESTADO = 'abierta';
  process.env.VERCEL_ENV = 'production';
  delete process.env.INVITACIONES_DROP_SHA256;
  assert.equal(tipoInvitacion(req),null);
});

test('al comenzar el drop vence la invitación y entra la tienda pública', t => {
  const codigo = preparar(t);
  const req = con(cookieInvitacion(codigo));
  Date.now.mock.mockImplementation(() => drop);
  assert.equal(cookieInvitacion(codigo),null);
  assert.equal(tipoInvitacion(req),null);
  assert.equal(merchAbierta(),true);
  assert.equal(exigirTienda(new Request(dominio + '/merch')),null);
  process.env.DROP_AT = '2100-01-01T00:00:00Z';
  assert.equal(tipoInvitacion(req),null);
  assert.equal(cookieInvitacion(codigo),null);
});

test('el acceso anticipado exige las mismas protecciones que la compra pública y nunca se cruza con la demo', t => {
  preparar(t);
  const faltan = invitacion => faltantesCompra({publico:false, pasarela:pasarela(), invitacion});
  assert.deepEqual(faltan('real'),[]);
  assert.ok(faltan('prueba').length);
  assert.ok(faltan(null).includes('apertura de ventas'));
  for (const k of ['CORREO_ACTIVO','STRIPE_WEBHOOK_SECRET','STRIPE_SECRET_KEY','PEDIDOS_CLAVE','PAGOS_REALES']) {
    const v = process.env[k]; delete process.env[k];
    assert.ok(faltan('real').length,k);
    process.env[k] = v;
  }
  process.env.VERCEL_ENV = 'preview';
  assert.ok(faltan('real').length && faltan('prueba').length);
  process.env.STRIPE_SECRET_KEY = 'rk_test_simulada';
  assert.deepEqual(faltan('prueba'),[]);
  assert.ok(faltan('real').length);
});
