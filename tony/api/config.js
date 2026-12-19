import { json, cors, preflight } from './_lib/http.js';
import { fechaDrop, merchAbierta } from './_lib/seguridad.js';

import { faltantesCompra } from './_lib/tienda.js';
import { VENTA_CERRADA } from './_lib/cierre.js';
import { pasarelaTienda as pasarela } from './_lib/paypal.js';

export const OPTIONS = preflight;

export function GET(request) {
  const drop = fechaDrop();
  const abierta = merchAbierta();
  const venta = abierta
    && !faltantesCompra({ publico: true, pasarela: pasarela() }).length;
  return json(
    { drop, venta, merch: abierta ? 'abierta' : 'cerrada', soldout: VENTA_CERRADA, ahora: new Date().toISOString() },
    200,
    // Sin caché: `ahora` sirve para corregir el reloj del visitante; una copia de CDN lo atrasaría.
    { ...cors(request), 'cache-control': 'no-store' },
  );
}
