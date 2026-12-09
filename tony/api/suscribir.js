import { q } from './_lib/db.js';
import { ErrorHttp, cors, json, leerJson, manejar, origenPermitido, ipDe, preflight } from './_lib/http.js';
import { ipHash, limitar } from './_lib/seguridad.js';
import { normalizarEmail, procesarCorreo, puedeEnviarA } from './_lib/correo.js';
import { correoSuscripcion } from './_lib/plantillas.js';
import { emailValido } from './_lib/tienda.js';

export const OPTIONS = preflight;

export const POST = manejar(async request => {
  const h = cors(request);
  if (!origenPermitido(request)) throw new ErrorHttp(403, 'origen', 'Origen no permitido');
  const datos = await leerJson(request, 2048);

  // Campo trampa: los bots lo llenan, las personas no lo ven. Se responde igual pero no se guarda nada.
  if (typeof datos.sitio === 'string' && datos.sitio.trim()) return json({ ok: true, estado: 'nuevo', correo: 'no_enviado' }, 201, h);

  const email = String(datos.email ?? '').trim();
  if (!emailValido(email)) throw new ErrorHttp(422, 'email_invalido', 'Escribe un correo válido');

  const ip = ipHash(ipDe(request));
  if (!(await limitar(`sus:ip:${ip}`, 8, 600))) throw new ErrorHttp(429, 'demasiados', 'Demasiados intentos. Espera unos minutos.');
  if (!(await limitar('sus:global', 600, 60))) throw new ErrorHttp(429, 'saturado', 'Hay mucha demanda. Intenta en un minuto.');

  let origen = 'web';
  try { origen = new URL(request.headers.get('origin')).host; } catch { /* sin origen legible */ }

  const r = await q(
    `insert into suscriptores (email, email_norm, origen, ip_hash) values ($1, $2, $3, $4)
     on conflict (email_norm) do nothing returning id, email`,
    [email, normalizarEmail(email), origen.slice(0, 80), ip],
  );
  if (!r.rowCount) return json({ ok: true, estado: 'existente' }, 200, h);

  let correo = 'no_enviado';
  if (puedeEnviarA(email)) {
    const res = await procesarCorreo('suscriptores', r.rows[0].id, correoSuscripcion);
    correo = res.estado === 'enviado' ? 'enviado' : res.estado === 'fallido' ? 'fallido' : 'no_enviado';
  }
  return json({ ok: true, estado: 'nuevo', correo }, 201, h);
});
