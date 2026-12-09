import { json } from '../_lib/http.js';
import { tx } from '../_lib/db.js';
import { verificarFirma } from '../_lib/stripe.js';
import { liberarPedido, marcarPagado } from '../_lib/tienda.js';
import { procesarCorreo, puedeEnviarA } from '../_lib/correo.js';
import { correoPedidoPagado } from '../_lib/plantillas.js';
import { q } from '../_lib/db.js';

/*
 * Webhook de Stripe. ÚNICA vía para dar un pedido por pagado (la página de regreso solo consulta).
 * - Firma verificada con STRIPE_WEBHOOK_SECRET sobre el cuerpo crudo.
 * - Idempotente: el id del evento se registra en la misma transacción que el cambio de estado.
 */
export async function POST(request) {
  const cuerpo = await request.text();
  if (!verificarFirma(cuerpo, request.headers.get('stripe-signature'), process.env.STRIPE_WEBHOOK_SECRET)) {
    return json({ ok: false, error: 'firma' }, 400);
  }
  let evento;
  try { evento = JSON.parse(cuerpo); } catch { return json({ ok: false, error: 'json' }, 400); }

  const sesion = evento.data?.object || {};
  const pedidoId = sesion.metadata?.pedido_id || sesion.client_reference_id;
  let pagadoId = null;

  try {
    const resultado = await tx(async c => {
      const nuevo = await c.query(
        'insert into eventos_pasarela (id, tipo) values ($1, $2) on conflict (id) do nothing returning id',
        [evento.id, evento.type],
      );
      if (!nuevo.rowCount) return 'duplicado';
      let r = 'ignorado';
      if (pedidoId && /^[0-9a-f-]{36}$/.test(pedidoId)) {
        if ((evento.type === 'checkout.session.completed' || evento.type === 'checkout.session.async_payment_succeeded')
            && sesion.payment_status === 'paid') {
          r = await marcarPagado(c, {
            pedidoId, sesionId: sesion.id, pagoId: sesion.payment_intent || null,
            total: sesion.amount_total, moneda: sesion.currency,
          });
          if (r === 'pagado' || r === 'pagado_con_revision') pagadoId = pedidoId;
        } else if (evento.type === 'checkout.session.expired' || evento.type === 'checkout.session.async_payment_failed') {
          r = (await liberarPedido(pedidoId, 'expirado', c)) ? 'liberado' : 'sin_cambio';
        }
      }
      await c.query('update eventos_pasarela set resultado = $2 where id = $1', [evento.id, r]);
      return r;
    });

    if (pagadoId) {
      const p = (await q('select * from pedidos where id = $1', [pagadoId])).rows[0];
      if (p && puedeEnviarA(p.email)) {
        const lineas = (await q('select * from pedido_lineas where pedido_id = $1 order by producto_nombre, talla', [pagadoId])).rows;
        await procesarCorreo('pedidos', pagadoId, fila => correoPedidoPagado(fila, lineas));
      }
    }
    return json({ ok: true, resultado });
  } catch (e) {
    console.error('[webhook]', e && e.stack || e);
    return json({ ok: false, error: 'interno' }, 500); // Stripe reintentará
  }
}
