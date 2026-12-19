import { POLITICA, importesValidos } from './tarifa.js';
import crypto from 'node:crypto';
import { igual, hmac } from './seguridad.js';
import { avisoEnvio } from './plazo.js';

/*
 * Stripe Checkout por REST (sin SDK).
 * El selector de producción elige un solo comercio. Nunca se usa la clave del
 * anterior como respaldo si falta la clave o la firma de la nueva cuenta.
 */
export const cuentaTonyMX = () => process.env.PAGOS_REALES === 'tony-mx';
export const firmaWebhookActiva = () => cuentaTonyMX()
  ? process.env.TONY_STRIPE_FIRMA?.trim() : process.env.STRIPE_WEBHOOK_SECRET;

export function pasarela() {
  if (cuentaTonyMX()) {
    const clave = process.env.TONY_STRIPE_CLAVE?.trim();
    if (process.env.VERCEL_ENV !== 'production') {
      return { disponible:false, modo:'real', motivo:'entorno_no_productivo' };
    }
    if (!/^rk_live_[A-Za-z0-9]+$/.test(clave || '') || !/^whsec_[A-Za-z0-9]+$/.test(firmaWebhookActiva() || '')) {
      return { disponible:false, modo:'real', motivo:'stripe_no_configurado' };
    }
    return { disponible:true, modo:'real', clave };
  }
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
  if (!r.ok) {
    // El texto libre de Stripe puede incluir partes de la llave y datos de facturación.
    const codigo = String(datos.error?.code || 'error').replace(/[^a-z0-9_]/gi, '').slice(0, 60);
    throw new Error('stripe ' + r.status + ' ' + codigo);
  }
  return datos;
}

// Firma del regreso, separada del token de seguimiento y de la cookie de compra.
export const firmaRegreso = p => hmac(process.env.PEDIDOS_CLAVE, 'retorno-mx-v1:' + p.id);

export async function crearSesionCheckout({ pedido, lineas, base, anticipado = false }) {
  if (!importesValidos(pedido, lineas)) throw new Error('Pedido fuera de tarifa o destino');
  const d = pedido.direccion;
  const meta = { tienda: 'tony_aguirre', politica: POLITICA, origen: 'MX', pedido_id: pedido.id, folio: pedido.folio };
  // Stripe recibe el folio y una prueba de regreso, nunca el token de consulta del pedido.
  // El navegador que pagó conserva el token en sessionStorage; en otro dispositivo se usa el enlace del correo.
  const volver = `${base}/mi-pedido?f=${encodeURIComponent(pedido.folio)}`;
  const resumen = lineas.map(l => `${l.variante_id}:${l.cantidad}`).join(',').slice(0, 500);
  const origenVenta = anticipado ? { canal: 'acceso_anticipado' } : {};
  const cuerpo = {
    mode: 'payment',
    billing_address_collection: 'required',
    automatic_tax: { enabled: false },
    allow_promotion_codes: false,
    locale: 'es',
    // Solo identifica esta tienda en Checkout. El titular fiscal se acredita en Stripe.
    branding_settings: { display_name: 'Tony Aguirre' },
    custom_text: { submit: { message: 'Compra, tarjeta, facturación y envío solo en México. Vuelve a la tienda para confirmar el pago. ' + avisoEnvio(pedido.modo) } },
    customer_email: pedido.email,
    client_reference_id: pedido.id,
    allowed_payment_method_types: ['card'],
    // Mantener la misma moneda desde el carrito hasta el recibo, también en México.
    adaptive_pricing: { enabled: false },
    expires_at: Math.floor(new Date(pedido.reserva_expira).getTime() / 1000),
    success_url: `${volver}&regreso=1#v=${firmaRegreso(pedido)}`,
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
        display_name: 'Envío obligatorio · México',
        fixed_amount: { amount: pedido.envio_centavos, currency: pedido.moneda },
      },
    }],
    metadata: { ...origenVenta, ...meta, lineas: resumen },
    payment_intent_data: {
      capture_method: 'manual',
      // Dirección inmutable del formulario de la tienda. Stripe pide únicamente
      // la de facturación, sin ofrecer un segundo destino ni un segundo porte.
      shipping: { name: pedido.nombre, phone: pedido.telefono, address: {
        line1: d.calle, line2: d.colonia, city: d.ciudad, state: d.estado, postal_code: d.cp, country: 'MX',
      } },
      metadata: { ...origenVenta, ...meta },
    },
  };
  const s = await llamar('/v1/checkout/sessions', { cuerpo, idem: 'checkout-' + pedido.id });
  if (s.amount_total !== pedido.total_centavos || s.currency !== 'mxn' || s.livemode !== (pedido.modo === 'real') ||
      s.amount_subtotal !== pedido.subtotal_centavos || s.total_details?.amount_shipping !== pedido.envio_centavos ||
      s.total_details.amount_tax !== 0 || s.total_details.amount_discount !== 0 || s.adaptive_pricing?.enabled === true) {
    throw new Error('Stripe devolvió un desglose inesperado');
  }
  return s;
}

export async function consultarSesion(id, expandir = false) {
  const extra = expandir ? '?expand[]=payment_intent.payment_method&expand[]=payment_intent.latest_charge' : '';
  return llamar('/v1/checkout/sessions/' + encodeURIComponent(id) + extra, { metodo: 'GET' });
}

export const capturar = (pi, p) => llamar('/v1/payment_intents/' + encodeURIComponent(pi) + '/capture', {
  idem: 'captura-mx-' + p.id,
  // Es una sola captura por el importe exacto. Stripe reserva final_capture para capturas múltiples.
  cuerpo: { amount_to_capture: p.total_centavos, metadata: { validacion_mx: 'aprobada' } },
});
export const cancelar = (pi, p) => llamar('/v1/payment_intents/' + encodeURIComponent(pi) + '/cancel', {
  idem: 'cancelar-mx-' + p.id, cuerpo: { cancellation_reason: 'abandoned' },
});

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
