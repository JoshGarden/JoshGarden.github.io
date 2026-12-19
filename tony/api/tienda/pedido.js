import { facturacionMX } from '../_lib/facturacion-mx.js';
import { enMexico, MENSAJE_MX } from '../_lib/tarifa.js';
import { cookieCompra } from '../_lib/compra-mx.js';
import { ErrorHttp, json, leerJson, manejar, origenPermitido, ipDe, baseDe } from '../_lib/http.js';
import { esPreview, exigirTienda, ipHash, limitar, redactar } from '../_lib/seguridad.js';
import { crearPedido, esPublico, faltantesCompra, liberarPedido, validarCliente } from '../_lib/tienda.js';
import { crearSesionCheckout } from '../_lib/stripe.js';
import { pasarelaTienda as pasarela, crearOrdenPayPal, firmaPayPal } from '../_lib/paypal.js';
import { q } from '../_lib/db.js';

/*
 * Crea el pedido (reserva existencias en modo real) y la sesión de Stripe Checkout.
 * El estado del pedido se consulta en /mi-pedido con su enlace firmado (POST /api/pedido/estado).
 */
export const POST = manejar(async request => {
  const invitacion = exigirTienda(request);
  if (!origenPermitido(request)) throw new ErrorHttp(403, 'origen', 'Origen no permitido');
  if (!enMexico(request)) throw new ErrorHttp(403, 'solo_mexico', MENSAJE_MX);
  if (!(await limitar(`ped:${ipHash(ipDe(request))}`, 10, 3600))) throw new ErrorHttp(429, 'demasiados', 'Demasiados pedidos en poco tiempo. Espera un rato.');
  const datos = await leerJson(request, 8192) || {};
  const preview = !invitacion && esPreview(request);
  const p = pasarela();
  // Antes de validar o apartar nada: con configuración incompleta no hay pedido (ni reserva).
  const faltan = faltantesCompra({ publico: esPublico(preview), pasarela: p, invitacion });
  if (faltan.length) {
    console.error('[pedido] tienda no lista:', faltan.join(', '));
    throw new ErrorHttp(503, 'tienda_no_lista', 'La tienda todavía no puede recibir pedidos', preview ? { faltan } : undefined);
  }
  const paypal = p.proveedor === 'paypal';
  if (paypal !== (datos.proveedor === 'paypal') || (paypal && (!p.disponible || invitacion))) {
    throw new ErrorHttp(409, 'cambio_pasarela', 'Actualiza la tienda antes de continuar.');
  }
  // Las compras sandbox solo usan el buzón interno autorizado por el webhook.
  if (invitacion === 'prueba') {
    if (!datos.cliente || typeof datos.cliente !== 'object') throw new ErrorHttp(422, 'datos_invalidos', 'Faltan datos de envío.');
  }
  const cliente = validarCliente(datos.cliente);
  if (invitacion === 'prueba') {
    const pais = cliente.direccion.pais;
    // No conservar datos personales que alguien haya escrito en la demo.
    cliente.email = process.env.STRIPE_TEST_EMAIL?.trim() || 'hola@tonyaguirre.com.mx';
    cliente.nombre = 'Cliente de prueba';
    cliente.telefono = '+52 55 5555 0100';
    cliente.direccion = { pais, calle: '100 Calle Ejemplo', colonia: 'Centro', ciudad: 'Cuauhtémoc', estado: 'Ciudad de México', cp: '06000' };
  }
  if (paypal) {
    const factura = facturacionMX(datos.facturacion);
    cliente.direccion.facturacion_pais = factura.country_code;
  }
  const { pedido, lineas, token } = await crearPedido({ entrada: datos.lineas, cliente, modo: p.modo });

  if (!p.disponible) {
    // Solo vista previa en modo prueba sin clave: el pedido queda pendiente, sin cobro, y la reserva vence sola.
    return json({ ok: true, folio: pedido.folio, token, pagar_url: null, aviso: 'pasarela_no_configurada' }, 201);
  }
  try {
    if (paypal) {
      const s = await crearOrdenPayPal({pedido,lineas,facturacion:datos.facturacion});
      await q("update pedidos set pasarela='paypal', pasarela_sesion=$2, pasarela_url=$3, actualizado=now() where id=$1",
        [pedido.id,s.id,s.url]);
      return json({ok:true, folio:pedido.folio, token, paypal:s.id, v:firmaPayPal(pedido), pagar_url:s.url},
        201, {'set-cookie':cookieCompra(pedido)});
    }
    const sesion = await crearSesionCheckout({ pedido, lineas, base: baseDe(request), anticipado: invitacion === 'real' });
    await q(`update pedidos set pasarela = 'stripe', pasarela_sesion = $2, pasarela_url = $3, actualizado = now() where id = $1`,
      [pedido.id, sesion.id, sesion.url]);
    return json({ ok: true, folio: pedido.folio, token, pagar_url: sesion.url }, 201, { 'set-cookie': cookieCompra(pedido) });
  } catch (e) {
    console.error(paypal ? '[paypal]' : '[stripe]', pedido.folio, redactar(e.message));
    await liberarPedido(pedido.id, 'cancelado');
    throw new ErrorHttp(502, 'pasarela_error', 'No pudimos iniciar el pago. Tu carrito sigue intacto; intenta de nuevo.');
  }
});
