import { tx } from './db.js';
import { ErrorHttp } from './http.js';
import { igual, merchAbierta } from './seguridad.js';
import { mismoComprador } from './compra-mx.js';
import { liberarPedido, lineasDe, marcarPagado } from './tienda.js';
import { enMexico } from './tarifa.js';
import { procesarCorreo, puedeEnviarA } from './correo.js';
import { correoPedidoPagado } from './plantillas.js';
import { consultarPayPal, capturarPayPal, firmaPayPal, pasarelaTienda,
  fuenteMexicana, ordenCorrecta, capturaConfirmada } from './paypal.js';

// El indicador se guarda ANTES de llamar a /capture. Si se pierde la respuesta,
// nunca se libera mercancía con un posible pago en curso. El cron solo consulta.
const iniciada = 'paypal_captura_solicitada';
async function revisar(id, retorno, permitirCaptura) {
  return tx(async c => {
    const p = (await c.query('select * from pedidos where id=$1 for update',[id])).rows[0];
    const via = pasarelaTienda();
    if (!p || p.pasarela !== 'paypal' || !p.pasarela_sesion || p.estado !== 'pendiente_pago' ||
        p.modo !== via.modo || !via.disponible || via.proveedor !== 'paypal') return 'sin_cambio';
    if (retorno && (!mismoComprador(p,retorno.request) || !igual(retorno.v,firmaPayPal(p)) ||
        !enMexico(retorno.request))) throw new ErrorHttp(403,'navegador','Termina el pago en México desde el navegador original.');
    const s = await consultarPayPal(p.pasarela_sesion);
    const lineas = await lineasDe(p.id,c);
    if (!ordenCorrecta(p,lineas,s) || p.requiere_revision) return 'respuesta_inesperada';
    if (p.modo === 'real' && !lineas.every(l=>l.stock_descontado)) return 'sin_reserva';
    const recibido = capturaConfirmada(p,s);
    if (recibido && p.pasarela_pago === iniciada) {
      const estado = await marcarPagado(c,{pedidoId:p.id, sesionId:s.id, pagoId:recibido,
        total:p.total_centavos, moneda:p.moneda, livemode:p.modo === 'real', capturaValidada:true, proveedor:'paypal'});
      if (p.modo === 'prueba') await c.query("update pedidos set correo_estado='omitido' where id=$1",[id]);
      return {estado,p,lineas};
    }
    const vencida = new Date(p.reserva_expira).getTime() <= Date.now();
    if (s.status === 'COMPLETED' || s.purchase_units[0].payments?.captures?.length || (p.pasarela_pago && vencida)) {
      const pendiente = s.purchase_units[0].payments?.captures?.[0]?.status === 'PENDING';
      if (pendiente) return 'procesando';
      await c.query("update pedidos set estado='en_revision', requiere_revision='Verificar pago PayPal', actualizado=now() where id=$1",[id]);
      return 'en_revision';
    }
    if (!p.pasarela_pago && (vencida || s.status === 'VOIDED')) {
      await liberarPedido(id,'expirado',c);
      return 'liberado';
    }
    if (!retorno || !permitirCaptura || s.status !== 'APPROVED' || !merchAbierta()) return 'esperando_regreso';
    if (!fuenteMexicana(s,p)) {
      if (p.pasarela_pago) return 'sin_confirmar';
      await liberarPedido(id,'cancelado',c);
      return 'cancelado';
    }
    if (p.pasarela_pago && p.pasarela_pago !== iniciada) return 'sin_cambio';
    if (!p.pasarela_pago) await c.query('update pedidos set pasarela_pago=$2, actualizado=now() where id=$1',[id,iniciada]);
    return {capturar:p};
  });
}

export async function conciliarPayPal(id,retorno=null) {
  let resultado = await revisar(id,retorno,true);
  if (resultado.capturar) {
    // PayPal-Request-Id estable por pedido, incluso ante dos pestañas o reintentos.
    await capturarPayPal(resultado.capturar);
    resultado = await revisar(id,retorno,false);
  }
  if (resultado.estado === 'pagado' && resultado.p.modo === 'real' && puedeEnviarA(resultado.p.email)) {
    await procesarCorreo('pedidos',id,fila=>correoPedidoPagado(fila,resultado.lineas));
  }
  return resultado.estado || resultado;
}
