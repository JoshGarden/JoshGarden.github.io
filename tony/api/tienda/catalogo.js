import { json, manejar } from '../_lib/http.js';
import { esPreview, exigirTienda } from '../_lib/seguridad.js';
import { catalogo, esPublico, faltantesCompra } from '../_lib/tienda.js';
import { pasarela } from '../_lib/stripe.js';

export const GET = manejar(async request => {
  exigirTienda(request);
  const preview = esPreview(request);
  const p = pasarela();
  const faltan = faltantesCompra({ publico: esPublico(preview), pasarela: p });
  const datos = await catalogo(p.modo);
  return json({
    ok: true, ...datos, vista_previa: preview,
    compra_disponible: faltan.length === 0,
    // Los nombres de la configuración que falta solo se muestran en la vista previa privada.
    ...(preview ? { faltan } : {}),
    pago_disponible: p.disponible, pago_motivo: p.disponible ? null : p.motivo,
  });
});
