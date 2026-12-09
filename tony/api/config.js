import { json, cors, preflight } from './_lib/http.js';
import { fechaDrop, merchAbierta } from './_lib/seguridad.js';

export const OPTIONS = preflight;

export function GET(request) {
  return json(
    { drop: fechaDrop(), merch: merchAbierta() ? 'abierta' : 'cerrada', ahora: new Date().toISOString() },
    200,
    // Sin caché: `ahora` sirve para corregir el reloj del visitante; una copia de CDN lo atrasaría.
    { ...cors(request), 'cache-control': 'no-store' },
  );
}
