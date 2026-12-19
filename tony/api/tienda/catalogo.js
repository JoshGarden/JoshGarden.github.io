import { enMexico } from '../_lib/tarifa.js';
import { json, manejar } from '../_lib/http.js';
import { esPreview, exigirTienda } from '../_lib/seguridad.js';
import { catalogo, esPublico, faltantesCompra } from '../_lib/tienda.js';
import { pasarelaTienda as pasarela } from '../_lib/paypal.js';

export const GET = manejar(async request => {
  const invitacion = exigirTienda(request);
  const preview = !invitacion && esPreview(request);
  const p = pasarela();
  const faltan = faltantesCompra({ publico: esPublico(preview), pasarela: p, invitacion });
  const datos = await catalogo(p.modo);
  if (invitacion === 'real' && !datos.cobertura_definida) faltan.push('cobertura de envío');
  return json({
    acceso_anticipado: invitacion === 'real', demostracion: invitacion === 'prueba',
    ok: true, ...datos, vista_previa: preview,
    compra_disponible: faltan.length === 0 && enMexico(request), solo_mexico: !enMexico(request),
    // Los nombres de la configuración que falta solo se muestran en la vista previa privada.
    ...(preview ? { faltan } : {}),
    ...(p.proveedor === 'paypal' && p.disponible && !faltan.length && enMexico(request) ? {
      paypal: { metodo: p.metodo, cliente: process.env.TONY_PAYPAL_CLIENT_ID }
    } : {}),
    pago_disponible: p.disponible, pago_motivo: p.disponible ? null : p.motivo,
  });
});
