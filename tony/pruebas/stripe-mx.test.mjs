import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { pasarela, firmaWebhookActiva } from '../api/_lib/stripe.js';
import { POST as webhookMX } from '../api/pagos/stripe-mx.js';
import { POLITICA } from '../api/_lib/tarifa.js';

const nueva = 'whsec_firmaMxLocal';
const anterior = 'whsec_firmaAnteriorLocal';
function preparar(t) {
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  Object.assign(process.env, {
    VERCEL_ENV: 'production', PAGOS_REALES: 'tony-mx',
    STRIPE_SECRET_KEY: 'rk_live_anteriorLocal', STRIPE_WEBHOOK_SECRET: anterior,
    TONY_STRIPE_CLAVE: 'rk_live_nuevaLocal', TONY_STRIPE_FIRMA: nueva,
  });
}

test('el cambio de comercio no mezcla cuentas ni usa credenciales anteriores como respaldo', t => {
  preparar(t);
  assert.equal(pasarela().clave, 'rk_live_nuevaLocal');
  assert.equal(firmaWebhookActiva(), nueva);
  for (const [nombre, valor] of [['TONY_STRIPE_CLAVE', ''], ['TONY_STRIPE_CLAVE', 'rk_test_ficticia'],
    ['TONY_STRIPE_FIRMA', ''], ['VERCEL_ENV', 'preview'], ['PAGOS_REALES', '0']]) {
    const inicial = process.env[nombre];
    process.env[nombre] = valor;
    assert.equal(pasarela().disponible, false);
    assert.equal(pasarela().clave, undefined);
    process.env[nombre] = inicial;
  }
  process.env.PAGOS_REALES = '1';
  assert.equal(pasarela().clave, 'rk_live_anteriorLocal');
  assert.equal(firmaWebhookActiva(), anterior);
});

test('el webhook nuevo exige su firma, omite ventas de terceros y no toca pedidos de prueba', async t => {
  preparar(t);
  const id = randomUUID();
  const metadata = { tienda:'tony_aguirre', politica:POLITICA, pedido_id:id, folio:'TA-100000' };
  const enviar = async (cambio, firma = nueva) => {
    const cuerpo = JSON.stringify({ id:'evt_local', type:'checkout.session.completed', livemode:true,
      data:{object:{id:'cs_live_ficticia', client_reference_id:id, metadata, livemode:true, ...cambio}} });
    const ts = Math.floor(Date.now()/1000);
    const sig = createHmac('sha256',firma).update(ts+'.'+cuerpo).digest('hex');
    return webhookMX(new Request('https://example.invalid/api/pagos/stripe-mx',
      {method:'POST',body:cuerpo,headers:{'stripe-signature':`t=${ts},v1=${sig}`}}));
  };
  assert.equal((await enviar({}, anterior)).status,400);
  for (const cambio of [{metadata:{}},{metadata:{...metadata,tienda:'otra'}},{client_reference_id:randomUUID()},
    {livemode:false},{metadata:{...metadata,politica:'otra'}}]) {
    const resp = await enviar(cambio);
    assert.equal(resp.status,200);
    assert.equal((await resp.json()).resultado,'ignorado');
  }
});
