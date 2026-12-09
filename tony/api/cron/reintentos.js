import { json } from '../_lib/http.js';
import { q } from '../_lib/db.js';
import { igual } from '../_lib/seguridad.js';
import { liberarPedido } from '../_lib/tienda.js';
import { procesarCorreo, puedeEnviarA } from '../_lib/correo.js';
import { correoPedidoPagado, correoSuscripcion } from '../_lib/plantillas.js';

/*
 * Tarea programada (Vercel Cron, cada 15 min) con Authorization: Bearer CRON_SECRET.
 * - Libera reservas vencidas (sin Stripe al vencer; con Stripe, 1 h de margen tras su expiración).
 * - Reintenta correos fallidos o atascados. Las altas que nunca intentaron correo
 *   (correo apagado cuando se registraron) NO se envían en bloque desde aquí.
 * - Limpia contadores de abuso viejos.
 */
export async function GET(request) {
  const secreto = process.env.CRON_SECRET;
  const auth = request.headers.get('authorization') || '';
  if (!secreto || !igual(auth, `Bearer ${secreto}`)) return json({ ok: false }, 401);

  const vencidos = await q(
    `select id from pedidos where estado = 'pendiente_pago'
       and ((pasarela_sesion is null and reserva_expira < now())
         or (pasarela_sesion is not null and reserva_expira < now() - interval '1 hour'))
     limit 100`,
  );
  let liberados = 0;
  for (const { id } of vencidos.rows) if (await liberarPedido(id, 'expirado')) liberados++;

  const resumen = { liberados, suscriptores: {}, pedidos: {} };
  const contar = (obj, estado) => { obj[estado] = (obj[estado] || 0) + 1; };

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
      where estado = 'pagado' and correo_intentos < 6
        and (correo_estado in ('pendiente','fallido') or (correo_estado = 'enviando' and correo_reclamado < now() - interval '10 minutes'))
      order by pagado_en limit 25`,
  );
  for (const p of peds.rows) {
    if (!puedeEnviarA(p.email)) continue;
    const lineas = (await q('select * from pedido_lineas where pedido_id = $1 order by producto_nombre, talla', [p.id])).rows;
    contar(resumen.pedidos, (await procesarCorreo('pedidos', p.id, fila => correoPedidoPagado(fila, lineas))).estado);
  }

  await q(`delete from limites where ventana < now() - interval '1 day'`);
  return json({ ok: true, ...resumen });
}
