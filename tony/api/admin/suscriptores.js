import { json } from '../_lib/http.js';
import { q } from '../_lib/db.js';
import { igual } from '../_lib/seguridad.js';

/** Exporta la lista de espera en CSV. Requiere Authorization: Bearer ADMIN_KEY. */
export async function GET(request) {
  const clave = process.env.ADMIN_KEY;
  if (!clave || !igual(request.headers.get('authorization') || '', `Bearer ${clave}`)) return json({ ok: false }, 401);
  const r = await q(`select email, email_norm, creado, origen, correo_estado, correo_enviado, correo_proveedor_id from suscriptores order by id`);
  // Celdas que empiezan con = + - @ (o tab/retorno) se neutralizan con un apóstrofo: las comillas
  // CSV no impiden que Excel/Sheets las evalúen como fórmula. El dato guardado no cambia.
  const celda = v => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const csv = ['email,email_normalizado,registrado,origen,correo,correo_enviado,correo_id']
    .concat(r.rows.map(s => [s.email, s.email_norm, new Date(s.creado).toISOString(), s.origen, s.correo_estado, s.correo_enviado ? new Date(s.correo_enviado).toISOString() : '', s.correo_proveedor_id].map(celda).join(',')))
    .join('\n');
  return new Response(csv + '\n', {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="lista-espera-tony-${new Date().toISOString().slice(0, 10)}.csv"`,
      'cache-control': 'no-store',
    },
  });
}
