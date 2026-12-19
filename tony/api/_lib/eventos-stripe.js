import { json } from './http.js';
import { q, tx } from './db.js';
import { verificarFirma } from './stripe.js';
import { POLITICA } from './tarifa.js';
import { lineasDe, liberarPorPasarela, marcarPagado } from './tienda.js';
import { procesarCorreo, puedeEnviarA } from './correo.js';
import { correoPedidoPagado } from './plantillas.js';

/*
 * Webhook de Stripe. Confirma sesiones antiguas. En MXN solo el servidor valida y captura al regreso.
 * - Firma verificada con STRIPE_WEBHOOK_SECRET sobre el cuerpo crudo (tolerancia 5 min).
 * - Idempotente: el id del evento se registra en la misma transacción que el cambio de estado.
 * - Pago: exige payment_status = paid y que sesión, livemode, importe y moneda cuadren con el pedido;
 *   si algo no cuadra el pedido queda «en_revision» (sin correo de pagado ni surtido).
 * - Vencida/fallida: solo libera si la sesión y el modo son los del pedido.
 */
const PAGO = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded']);
const FIN = new Set(['checkout.session.expired', 'checkout.session.async_payment_failed']);

// La ruta fija la clave y el entorno. Ningún campo del evento elige el secreto.
export async function recibirStripe(request, { secreto, sandbox = false, soloTonyMX = false }) {
  const cuerpo = await request.text();
  if (!verificarFirma(cuerpo, request.headers.get('stripe-signature'), secreto)) {
    return json({ ok: false, error: 'firma' }, 400);
  }
  let evento;
  try { evento = JSON.parse(cuerpo); } catch { return json({ ok: false, error: 'json' }, 400); }
  if (typeof evento?.id !== 'string' || typeof evento?.type !== 'string') return json({ ok: false, error: 'evento' }, 400);

  const sesion = evento.data?.object || {};
  if (sandbox && (evento.livemode !== false || sesion.livemode !== false)) {
    return json({ ok: false, error: 'modo' }, 400);
  }
  if (!sandbox && process.env.VERCEL_ENV === 'production' && evento.livemode !== true) {
    return json({ ok: false, error: 'modo' }, 400);
  }
  const eventoId = sandbox ? 'sandbox:' + evento.id : evento.id;
  const posible = sesion.metadata?.pedido_id || sesion.client_reference_id;
  const pedidoId = typeof posible === 'string' && /^[0-9a-f-]{36}$/.test(posible) ? posible : null;
  // En la cuenta compartida Stripe envía los avisos de todos sus comercios.
  // Ignorar los ajenos antes de abrir la base o guardar datos de transacciones.
  if (soloTonyMX && (process.env.VERCEL_ENV !== 'production' ||
      evento.livemode !== true || sesion.livemode !== true ||
      !pedidoId || sesion.metadata?.tienda !== 'tony_aguirre' ||
      sesion.metadata?.politica !== POLITICA || sesion.metadata?.pedido_id !== pedidoId ||
      sesion.client_reference_id !== pedidoId || (!PAGO.has(evento.type) && !FIN.has(evento.type)))) {
    return json({ ok: true, resultado: 'ignorado' });
  }
  // livemode del evento y de la sesión: TODOS los valores presentes deben coincidir con el modo del pedido.
  const livemode = [evento.livemode, sesion.livemode].filter(v => typeof v === 'boolean');
  // Solo datos de conciliación, sin datos personales del comprador.
  const detalle = {
    sesion: sesion.id ?? null, livemode, payment_status: sesion.payment_status ?? null, status: sesion.status ?? null,
    amount_total: sesion.amount_total ?? null, currency: sesion.currency ?? null, payment_intent: sesion.payment_intent ?? null,
  };
  let pagadoId = null;

  try {
    const resultado = await tx(async c => {
      if (soloTonyMX) {
        const propio = await c.query(
          `select id from pedidos where id = $1 and pasarela_sesion = $2 and modo = 'real'
            and pasarela = 'stripe' and moneda = 'mxn' and folio = $3 for update`,
          [pedidoId, sesion.id, sesion.metadata.folio],
        );
        if (!propio.rowCount) return 'ignorado';
      }
      // Un aviso de pruebas nunca puede modificar un pedido real ni enviar mensajes a clientes.
      if (sandbox) {
        if (!pedidoId) return 'ignorado';
        const pedido = await c.query(
          `select id from pedidos where id = $1 and modo = 'prueba' and pasarela_sesion = $2
           and lower(email) = $3 for update`,
          [pedidoId, sesion.id, process.env.STRIPE_TEST_EMAIL?.trim().toLowerCase() || 'hola@tonyaguirre.com.mx'],
        );
        if (!pedido.rowCount) return 'ignorado';
      }
      const nuevo = await c.query(
        `insert into eventos_pasarela (id, tipo, pedido_id, detalle) values ($1, $2, $3, $4)
         on conflict (id) do nothing returning id`,
        [eventoId, evento.type, pedidoId, detalle],
      );
      if (!nuevo.rowCount) return 'duplicado';
      let r = 'ignorado';
      if (pedidoId && PAGO.has(evento.type)) {
        if (sesion.payment_status !== 'paid') r = 'pago_no_completado';
        else {
          r = await marcarPagado(c, {
            pedidoId, sesionId: sesion.id, pagoId: sesion.payment_intent || null,
            total: sesion.amount_total, moneda: sesion.currency, livemode,
          });
          if (r === 'pagado') pagadoId = pedidoId;
        }
      } else if (pedidoId && FIN.has(evento.type)) {
        r = await liberarPorPasarela(c, { pedidoId, sesionId: sesion.id, livemode });
      }
      await c.query('update eventos_pasarela set resultado = $2 where id = $1', [eventoId, r]);
      return r;
    });

    // Correo SOLO para pagos validados (nunca en revisión). Si falla, el cron lo reintenta.
    if (pagadoId) {
      const p = (await q('select * from pedidos where id = $1', [pagadoId])).rows[0];
      if (p && p.estado === 'pagado' && !p.requiere_revision && puedeEnviarA(p.email)) {
        const lineas = await lineasDe(pagadoId);
        await procesarCorreo('pedidos', pagadoId, fila => correoPedidoPagado(fila, lineas));
      }
    }
    return json({ ok: true, resultado });
  } catch (e) {
    console.error('[webhook]', e && e.stack || e);
    return json({ ok: false, error: 'interno' }, 500); // Stripe reintentará
  }
}
