import { ErrorHttp, json, leerJson, manejar } from '../_lib/http.js';
import { esAdmin, limitar } from '../_lib/seguridad.js';
import { actualizarEnvio, detalleAdmin, pendientesAdmin, validarEnvio } from '../_lib/envio.js';

/*
 * Preparación y envío de pedidos. Authorization: Bearer ADMIN_KEY.
 *   GET  /api/admin/envio              → pedidos pagados por entregar (sin datos personales)
 *   GET  /api/admin/envio?folio=TA-…   → detalle para surtir (dirección y contacto)
 *   POST /api/admin/envio {folio, estado, paqueteria?, guia?, rastreo_url?, nota?, corregir?}
 * No envía correos: el comprador ve el cambio en su enlace /mi-pedido.
 */
const autorizar = async request => {
  if (!esAdmin(request)) throw new ErrorHttp(401, 'no_autorizado', 'No autorizado');
  if (!(await limitar('admin:envio', 300, 3600))) throw new ErrorHttp(429, 'demasiados', 'Demasiadas solicitudes');
};

export const GET = manejar(async request => {
  await autorizar(request);
  const folio = new URL(request.url).searchParams.get('folio');
  return json(folio ? { ok: true, pedido: await detalleAdmin(folio) } : { ok: true, pedidos: await pendientesAdmin() });
});

export const POST = manejar(async request => {
  await autorizar(request);
  const datos = await leerJson(request, 4096);
  const pedido = await actualizarEnvio(String(datos.folio || '').trim().toUpperCase(), validarEnvio(datos));
  console.log('[envio]', pedido.folio, pedido.envio.estado);
  return json({ ok: true, pedido });
});
