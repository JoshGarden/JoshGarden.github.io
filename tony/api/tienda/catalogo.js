import { json, manejar } from '../_lib/http.js';
import { exigirTienda } from '../_lib/seguridad.js';
import { catalogo } from '../_lib/tienda.js';
import { pasarela } from '../_lib/stripe.js';

export const GET = manejar(async request => {
  exigirTienda(request);
  const p = pasarela();
  const datos = await catalogo(p.modo);
  return json({ ok: true, ...datos, pago_disponible: p.disponible, pago_motivo: p.disponible ? null : p.motivo });
});
