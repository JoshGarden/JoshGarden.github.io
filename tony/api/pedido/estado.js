import { ErrorHttp, json, leerJson, manejar, origenPermitido, ipDe } from '../_lib/http.js';
import { ipHash, limitar } from '../_lib/seguridad.js';
import { leerPedido } from '../_lib/tienda.js';
import { vistaComprador } from '../_lib/envio.js';

/*
 * Estado de un pedido para quien tiene su enlace (folio + token firmado), en cualquier dispositivo,
 * sin cookie y aunque la tienda esté cerrada. Va por POST para que el token no quede en URLs ni en logs de acceso.
 */
export const POST = manejar(async request => {
  if (!origenPermitido(request)) throw new ErrorHttp(403, 'origen', 'Origen no permitido');
  if (!(await limitar(`estado:${ipHash(ipDe(request))}`, 120, 600))) throw new ErrorHttp(429, 'demasiados', 'Demasiadas consultas. Espera un momento.');
  const datos = await leerJson(request, 1024);
  const vista = vistaComprador(await leerPedido(datos.f, datos.t));
  return json({ ok: true, pedido: vista }, 200, { 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow' });
});
