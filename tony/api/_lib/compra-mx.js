import { tx } from './db.js';
import { ErrorHttp } from './http.js';
import { hmac, igual, leerCookie } from './seguridad.js';
import { cancelar, capturar, consultarSesion, firmaRegreso, pasarela } from './stripe.js';
import { liberarPedido, lineasDe, marcarPagado } from './tienda.js';
import { ENVIO, enMexico, importesValidos, POLITICA } from './tarifa.js';
import { procesarCorreo, puedeEnviarA } from './correo.js';
import { correoPedidoPagado } from './plantillas.js';

const nombre = p => '__Host-pago-' + p.folio;
const firma = p => hmac(process.env.PEDIDOS_CLAVE, 'compra-mx-v1:' + p.id);
export const cookieCompra = p => nombre(p) + '=' + firma(p) + '; Path=/; Max-Age=3600; HttpOnly; Secure; SameSite=Lax';
export const mismoComprador = (p, req) => igual(leerCookie(req, nombre(p)), firma(p));

function sesionPropia(p, s) {
  const pi = s?.payment_intent;
  return p.moneda === 'mxn' && p.pasarela_sesion && s?.id === p.pasarela_sesion && s.mode === 'payment' &&
    s.client_reference_id === p.id && s.status === 'complete' && pi?.id?.startsWith('pi_') &&
    [s, pi].every(o => o.livemode === (p.modo === 'real') && o.metadata?.pedido_id === p.id &&
      o.metadata.tienda === 'tony_aguirre' && o.metadata.politica === POLITICA && o.metadata.folio === p.folio);
}

// Lista positiva. Ningún país, importe ni estado del pago procede del navegador.
export function autorizacionValida(p, lineas, s) {
  if (!sesionPropia(p, s) || !importesValidos(p, lineas)) return false;
  const pi = s.payment_intent, pm = pi.payment_method, cargo = pi.latest_charge;
  const envio = s.collected_information?.shipping_details || s.shipping_details;
  const paises = [s.metadata.origen, pi.metadata.origen, pi.shipping?.address?.country,
    s.customer_details?.address?.country, pm?.billing_details?.address?.country,
    cargo?.billing_details?.address?.country, pm?.card?.country, cargo?.payment_method_details?.card?.country];
  if (envio) paises.push(envio.address?.country);
  if (cargo?.shipping) paises.push(cargo.shipping.address?.country);
  return paises.every(pais => pais === 'MX') &&
    pm?.type === 'card' && pm.livemode === s.livemode && cargo?.payment_method_details?.type === 'card' &&
    cargo.payment_intent === pi.id && cargo.payment_method === pm.id && cargo.livemode === s.livemode &&
    pi.capture_method === 'manual' && [s, pi, cargo].every(o => o.currency === 'mxn') &&
    s.amount_subtotal === p.subtotal_centavos && s.amount_total === p.total_centavos &&
    s.total_details?.amount_shipping === ENVIO && s.total_details.amount_tax === 0 &&
    s.total_details.amount_discount === 0 && pi.amount === p.total_centavos && cargo.amount === pi.amount &&
    (pi.status === 'requires_capture' ? pi.amount_capturable === pi.amount && cargo.captured === false :
      pi.status === 'succeeded' && cargo.captured === true && pi.amount_received === pi.amount &&
      pi.metadata.validacion_mx === 'aprobada');
}

// Única ruta que captura. Solo el regreso firmado de Stripe en el navegador que
// empezó el pago puede hacerlo. El cron únicamente cancela o concilia. Las claves
// de idempotencia son estables aun si se pierde la respuesta tras una captura.
export async function conciliarMX(id, retorno = null) {
  const resultado = await tx(async c => {
    const p = (await c.query("select * from pedidos where id=$1 for update", [id])).rows[0];
    if (!p || p.pasarela === 'paypal' || p.moneda !== 'mxn' || p.estado !== 'pendiente_pago' ||
        p.modo !== pasarela().modo || !p.pasarela_sesion) return 'sin_cambio';
    if (retorno && (!mismoComprador(p, retorno.request) || !igual(retorno.v, firmaRegreso(p)))) {
      throw new ErrorHttp(403, 'navegador', 'Termina el pago en el navegador donde iniciaste la compra.');
    }
    const s = await consultarSesion(p.pasarela_sesion, true);
    if (s.status === 'open') return 'abierta';
    if (s.status === 'expired' && s.id === p.pasarela_sesion && s.livemode === (p.modo === 'real') &&
        s.payment_status === 'unpaid' && s.metadata?.pedido_id === p.id) {
      await liberarPedido(p.id, 'expirado', c);
      return 'liberado';
    }
    if (!sesionPropia(p, s)) return 'respuesta_inesperada';
    const pi = s.payment_intent;
    const lineas = await lineasDe(id, c);
    const valida = autorizacionValida(p, lineas, s);
    const vigente = new Date(p.reserva_expira).getTime() + 5 * 60000 > Date.now();
    let pago = pi;
    if (pi.status === 'requires_capture') {
      if (!retorno && vigente && valida) return 'esperando_regreso';
      if (!valida || !vigente || !retorno || !enMexico(retorno.request) ||
          p.requiere_revision || (p.modo === 'real' && !lineas.every(l => l.stock_descontado))) {
        pago = await cancelar(pi.id, p);
      } else {
        pago = await capturar(pi.id, p);
      }
    }
    if (pago.id !== pi.id || pago.livemode !== s.livemode) return 'respuesta_inesperada';
    if (pago.status === 'canceled') {
      await liberarPedido(p.id, 'cancelado', c);
      return 'cancelado';
    }
    if (pago.status !== 'succeeded') return 'sin_confirmar';
    if (!valida || pago.metadata?.validacion_mx !== 'aprobada' || pago.amount_received !== p.total_centavos ||
        pago.currency !== 'mxn') {
      await c.query("update pedidos set estado='en_revision', requiere_revision='Verificar captura MX en Stripe', actualizado=now() where id=$1", [id]);
      return 'en_revision';
    }
    const estado = await marcarPagado(c, { pedidoId: id, sesionId: s.id, pagoId: pago.id,
      total: pago.amount_received, moneda: pago.currency, livemode: pago.livemode, capturaValidada: true });
    if (p.modo === 'prueba') await c.query("update pedidos set correo_estado='omitido' where id=$1", [id]);
    return { estado, p, lineas };
  });
  if (resultado.estado === 'pagado' && resultado.p.modo === 'real' && puedeEnviarA(resultado.p.email)) {
    await procesarCorreo('pedidos', id, fila => correoPedidoPagado(fila, resultado.lineas));
  }
  return resultado.estado || resultado;
}
