import { json, leerJson, manejar, ErrorHttp } from '../_lib/http.js';
import { q } from '../_lib/db.js';
import { igual, limitar } from '../_lib/seguridad.js';
import { configCorreo, enviar, normalizarEmail, puedeEnviarA } from '../_lib/correo.js';
import { correoSuscripcion } from '../_lib/plantillas.js';

/*
 * Envío de prueba CONTROLADO de la confirmación de la lista de espera (para revisar el diseño).
 * POST /api/admin/correo-prueba  { "email": "..." }   Authorization: Bearer ADMIN_KEY
 *
 * - Solo a un correo que YA está en la lista y cuyo dominio es el del remitente (buzones propios
 *   del sitio): nunca a terceros, aunque se tenga la llave.
 * - No toca la fila del suscriptor (estado, intentos, fecha e ID del envío original se conservan)
 *   y no reenvía nada a la lista.
 * - Máximo 3 por hora. El asunto lleva «[Prueba]» para distinguirlo.
 */
export const POST = manejar(async request => {
  const clave = process.env.ADMIN_KEY;
  if (!clave || !igual(request.headers.get('authorization') || '', `Bearer ${clave}`)) return json({ ok: false }, 401);

  const { email } = await leerJson(request, 512);
  const norm = normalizarEmail(email);
  const c = configCorreo();
  const dominio = ((c.remitente.match(/@([^>\s]+)/) || [])[1] || '').toLowerCase();
  if (!dominio || !norm.endsWith(`@${dominio}`)) throw new ErrorHttp(403, 'destino', 'Solo se permiten buzones del dominio del remitente');
  if (!puedeEnviarA(norm)) throw new ErrorHttp(409, 'correo_inactivo', 'El correo está desactivado o el destino no está permitido');

  const r = await q('select * from suscriptores where email_norm = $1', [norm]);
  const fila = r.rows[0];
  if (!fila) throw new ErrorHttp(404, 'no_registrado', 'Ese correo no está en la lista');
  if (!(await limitar('admin:correo-prueba', 3, 3600))) throw new ErrorHttp(429, 'demasiados', 'Máximo 3 pruebas por hora');

  const m = correoSuscripcion(fila);
  const id = await enviar({ ...m, asunto: `[Prueba] ${m.asunto}`, idem: `prueba-suscriptores-${fila.id}-${Date.now()}` });
  return json({ ok: true, enviado: true, proveedor: c.proveedor, proveedor_id: id }, 200, { 'cache-control': 'no-store' });
});
