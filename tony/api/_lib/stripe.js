import crypto from 'node:crypto';
import { igual } from './seguridad.js';
import { avisoEnvio } from './plazo.js';

/*
 * Stripe Checkout por REST (sin SDK).
 * Claves live (sk_live_/rk_live_) quedan bloqueadas salvo PAGOS_REALES=1: la tienda corre en modo prueba.
 */
export function pasarela() {
  const clave = process.env.STRIPE_SECRET_KEY;
  if (!clave) return { disponible: false, modo: 'prueba', motivo: 'sin_clave' };
  const live = /^(sk|rk)_live_/.test(clave);
  if (!live && !/^(sk|rk)_test_/.test(clave)) return { disponible: false, modo: 'prueba', motivo: 'clave_invalida' };
  if (live && process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') {
    return { disponible: false, modo: 'real', motivo: 'entorno_no_productivo' };
  }
  if (live && process.env.PAGOS_REALES !== '1') return { disponible: false, modo: 'real', motivo: 'live_bloqueada' };
  return { disponible: true, modo: live ? 'real' : 'prueba', clave };
}

function aFormulario(obj, prefijo = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const nombre = prefijo ? `${prefijo}[${k}]` : k;
    if (typeof v === 'object') aFormulario(v, nombre, out);
    else out.append(nombre, String(v));
  }
  return out;
}

async function llamar(ruta, { metodo = 'POST', cuerpo, idem } = {}) {
  const { clave, disponible } = pasarela();
  if (!disponible || !clave) throw new Error('Stripe no disponible en este entorno');
  const base = (process.env.STRIPE_API_BASE || 'https://api.stripe.com').replace(/\/$/, '');
  const r = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: {
      authorization: `Bearer ${clave}`,
      'stripe-version': '2026-11-18.endive',
      'content-type': 'application/x-www-form-urlencoded',
      ...(idem ? { 'idempotency-key': idem } : {}),
    },
    body: cuerpo ? aFormulario(cuerpo).toString() : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`stripe ${r.status}: ${datos.error?.message || 'error'}`.slice(0, 300));
  return datos;
}

export async function crearSesionCheckout({ pedido, lineas, base, anticipado = false }) {
  // Las URLs de regreso quedan guardadas en Stripe: llevan solo el folio, nunca el token del pedido.
  // El navegador que pagó conserva el token en sessionStorage; en otro dispositivo se usa el enlace del correo.
  const volver = `${base}/mi-pedido?f=${encodeURIComponent(pedido.folio)}`;
  const resumen = lineas.map(l => `${l.variante_id}:${l.cantidad}`).join(',').slice(0, 500);
  const origenVenta = anticipado ? { canal: 'acceso_anticipado' } : {};
  const cuerpo = {
    mode: 'payment',
    locale: 'es',
    custom_text: { submit: { message: avisoEnvio(pedido.modo) } },
    customer_email: pedido.email,
    client_reference_id: pedido.id,
    allowed_payment_method_types: ['card'],
    // Mantener la misma moneda desde el carrito hasta el recibo, también en México.
    adaptive_pricing: { enabled: false },
    expires_at: Math.floor(new Date(pedido.reserva_expira).getTime() / 1000),
    success_url: `${volver}&regreso=1`,
    cancel_url: `${volver}&cancelado=1`,
    line_items: lineas.map(l => ({
      quantity: l.cantidad,
      price_data: {
        currency: pedido.moneda,
        unit_amount: l.precio_unitario_centavos,
        product_data: {
          name: `${l.producto_nombre} · Talla ${l.talla}`,
          metadata: { variante_id: l.variante_id, talla: l.talla },
        },
      },
    })),
    shipping_options: [{
      shipping_rate_data: {
        type: 'fixed_amount',
        display_name: 'Envío (por pedido)',
        fixed_amount: { amount: pedido.envio_centavos, currency: pedido.moneda },
      },
    }],
    metadata: { ...origenVenta, pedido_id: pedido.id, folio: pedido.folio, lineas: resumen },
    payment_intent_data: { metadata: { ...origenVenta, pedido_id: pedido.id, folio: pedido.folio } },
  };
  return llamar('/v1/checkout/sessions', { cuerpo, idem: `checkout-${pedido.id}` });
}

/** Estado actual de una sesión de Checkout (para conciliar cuando falta el webhook). */
export async function consultarSesion(id) {
  return llamar(`/v1/checkout/sessions/${encodeURIComponent(id)}`, { metodo: 'GET' });
}

/** Verifica la cabecera Stripe-Signature (HMAC-SHA256 de `t.cuerpo`) con tolerancia de 5 minutos. */
export function verificarFirma(cuerpo, cabecera, secreto, tolerancia = 300) {
  if (!cabecera || !secreto) return false;
  let t = null;
  const firmas = [];
  for (const parte of cabecera.split(',')) {
    const [k, v] = parte.split('=');
    if (k === 't') t = Number(v);
    else if (k === 'v1' && v) firmas.push(v);
  }
  if (!t || !firmas.length || Math.abs(Date.now() / 1000 - t) > tolerancia) return false;
  const esperada = crypto.createHmac('sha256', secreto).update(`${t}.${cuerpo}`).digest('hex');
  return firmas.some(f => igual(f, esperada));
}
