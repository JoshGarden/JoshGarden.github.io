import { json, cors, preflight } from './_lib/http.js';
import { merchAbierta } from './_lib/seguridad.js';

/** Fecha del drop desde DROP_AT (ISO con zona). Sin valor válido, el contador no se muestra. */
function fechaDrop() {
  const v = (process.env.DROP_AT || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/.test(v)) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export const OPTIONS = preflight;

export function GET(request) {
  return json(
    { drop: fechaDrop(), merch: merchAbierta() ? 'abierta' : 'cerrada', ahora: new Date().toISOString() },
    200,
    // Sin caché: `ahora` sirve para corregir el reloj del visitante; una copia de CDN lo atrasaría.
    { ...cors(request), 'cache-control': 'no-store' },
  );
}
