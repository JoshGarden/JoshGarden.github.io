import { conciliarPayPal } from '../_lib/compra-paypal.js';
import { conciliarMX } from '../_lib/compra-mx.js';
import { json } from '../_lib/http.js';
import { q } from '../_lib/db.js';
import { igual } from '../_lib/seguridad.js';
import { diferenciasSesion, liberarPedido, lineasDe } from '../_lib/tienda.js';
import { consultarSesion, pasarela } from '../_lib/stripe.js';
import { procesarCorreo, puedeEnviarA } from '../_lib/correo.js';
import { correoPedidoPagado, correoSuscripcion } from '../_lib/plantillas.js';

/*
 * Tarea programada (Vercel Cron, cada 15 min) con Authorization: Bearer CRON_SECRET.
 * - Libera reservas vencidas sin sesión de pago; las de Stripe solo si Stripe confirma la sesión vencida sin pago.
 * - Reintenta correos fallidos o atascados (pedidos: solo pagados y validados, nunca en revisión). Las altas que nunca intentaron correo
 *   (correo apagado cuando se registraron) NO se envían en bloque desde aquí.
 * - Limpia contadores de abuso viejos.
 */
export async function GET(request) {
  const secreto = process.env.CRON_SECRET;
  const auth = request.headers.get('authorization') || '';
  if (!secreto || !igual(auth, `Bearer ${secreto}`)) return json({ ok: false }, 401);

  const resumen = { liberados: 0, conciliacion: {}, suscriptores: {}, pedidos: {} };
  const contar = (obj, estado) => { obj[estado] = (obj[estado] || 0) + 1; };

  // Sin sesión de pago nunca hubo cobro posible: se libera al vencer.
  const sinSesion = await q(
    `select id from pedidos where estado = 'pendiente_pago' and pasarela_sesion is null and reserva_expira < now() limit 100`,
  );
  for (const { id } of sinSesion.rows) if (await liberarPedido(id, 'expirado')) resumen.liberados++;

  // Con sesión de Stripe NO se libera por reloj: pudo pagarse y faltar el webhook. Se consulta a Stripe;
  // solo una sesión «expired» y sin pago devuelve las piezas. Si Stripe no responde, el pedido sigue apartado.
  const conSesion = await q(
    `select id, pasarela_sesion, modo, moneda, requiere_revision from pedidos
      where estado = 'pendiente_pago' and pasarela_sesion is not null and pasarela is distinct from 'paypal' and modo = $1 and
      ((moneda = 'mxn' and reserva_expira < now() + interval '25 minutes') or
       (moneda <> 'mxn' and reserva_expira < now() - interval '1 hour'))
      order by reserva_expira limit 25`, [pasarela().modo],
  );
  const pz = pasarela();
  for (const p of conSesion.rows) {
    if (!pz.disponible || pz.modo !== p.modo) { contar(resumen.conciliacion, 'sin_consulta'); continue; }
    try {
      if (p.moneda === 'mxn') {
        const resultado = await conciliarMX(p.id);
        contar(resumen.conciliacion, resultado);
        if (resultado === 'cancelado' || resultado === 'liberado') resumen.liberados++;
        continue;
      }
      const s = await consultarSesion(p.pasarela_sesion);
      const ajeno = s.metadata?.pedido_id !== undefined && s.metadata.pedido_id !== p.id;
      if (s.id !== p.pasarela_sesion || ajeno) contar(resumen.conciliacion, 'respuesta_inesperada');
      // livemode de la sesión debe ser booleano y coincidir con el modo del pedido; si no, nada se libera ni se marca.
      else if (diferenciasSesion(p, { sesionId: s.id, livemode: typeof s.livemode === 'boolean' ? [s.livemode] : [] }).length) {
        contar(resumen.conciliacion, 'modo_distinto');
      } else if (s.status === 'expired' && s.payment_status !== 'paid') {
        const libre = await liberarPedido(p.id, 'expirado');
        contar(resumen.conciliacion, libre ? 'liberado' : 'sin_cambio');
        if (libre) resumen.liberados++;
      } else if (s.status === 'complete' || s.payment_status === 'paid') {
        // Pagada según Stripe pero sin webhook procesado: se conserva apartado y se marca para conciliar.
        if (!p.requiere_revision) {
          await q(`update pedidos set requiere_revision = $2, actualizado = now() where id = $1 and estado = 'pendiente_pago'`,
            [p.id, 'Stripe reporta la sesión completada pero no llegó (o no se procesó) el webhook: conciliar']);
        }
        contar(resumen.conciliacion, 'pagado_sin_webhook');
      } else contar(resumen.conciliacion, 'abierta');
    } catch (e) {
      console.error('[cron stripe]', e.message);
      contar(resumen.conciliacion, 'error_consulta');
    }
  }

  const pp = await q(`select id from pedidos where pasarela='paypal' and estado='pendiente_pago'
    and (pasarela_pago is not null or reserva_expira < now()) order by actualizado limit 25`);
  for (const {id} of pp.rows) {
    try {
      const resultado = await conciliarPayPal(id);
      contar(resumen.conciliacion, 'paypal_' + resultado);
      if (resultado === 'liberado') resumen.liberados++;
    } catch { contar(resumen.conciliacion, 'paypal_error'); }
  }
  const subs = await q(
    `select id, email from suscriptores
      where correo_intentos between 1 and 5
        and (correo_estado = 'fallido' or (correo_estado = 'enviando' and correo_reclamado < now() - interval '10 minutes'))
      order by id limit 25`,
  );
  for (const s of subs.rows) {
    if (!puedeEnviarA(s.email)) continue;
    contar(resumen.suscriptores, (await procesarCorreo('suscriptores', s.id, correoSuscripcion)).estado);
  }

  const peds = await q(
    `select id, email from pedidos
      where estado = 'pagado' and requiere_revision is null and pagado_en is not null and pasarela in ('stripe','paypal') and correo_intentos < 6
        and (correo_estado in ('pendiente','fallido') or (correo_estado = 'enviando' and correo_reclamado < now() - interval '10 minutes'))
      order by pagado_en limit 25`,
  );
  for (const p of peds.rows) {
    if (!puedeEnviarA(p.email)) continue;
    const lineas = await lineasDe(p.id);
    contar(resumen.pedidos, (await procesarCorreo('pedidos', p.id, fila => correoPedidoPagado(fila, lineas))).estado);
  }

  await q(`delete from limites where ventana < now() - interval '1 day'`);
  return json({ ok: true, ...resumen });
}
