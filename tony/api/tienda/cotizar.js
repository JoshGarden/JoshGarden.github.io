import { ErrorHttp, json, leerJson, manejar, origenPermitido, ipDe } from '../_lib/http.js';
import { exigirTienda, ipHash, limitar } from '../_lib/seguridad.js';
import { cotizar } from '../_lib/tienda.js';
import { pasarelaTienda as pasarela } from '../_lib/paypal.js';

export const POST = manejar(async request => {
  exigirTienda(request);
  if (!origenPermitido(request)) throw new ErrorHttp(403, 'origen', 'Origen no permitido');
  if (!(await limitar(`cot:${ipHash(ipDe(request))}`, 120, 600))) throw new ErrorHttp(429, 'demasiados', 'Demasiadas solicitudes. Espera un momento.');
  const datos = await leerJson(request, 4096);
  return json({ ok: true, ...(await cotizar(datos.lineas, pasarela().modo)) });
});
