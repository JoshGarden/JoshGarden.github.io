import { ErrorHttp, json, leerJson, manejar, origenPermitido, ipDe, baseDe } from '../_lib/http.js';
import { exigirTienda, ipHash, limitar } from '../_lib/seguridad.js';
import { crearPedido, leerPedido, liberarPedido, validarCliente } from '../_lib/tienda.js';
import { crearSesionCheckout, pasarela } from '../_lib/stripe.js';
import { q } from '../_lib/db.js';

const ESTADOS = {
  pendiente_pago: 'Pendiente de pago',
  pagado: 'Pagado',
  en_revision: 'Pago en revisión',
  expirado: 'Vencido (no se completó el pago)',
  cancelado: 'Cancelado',
};

function vista({ pedido: p, lineas }) {
  const abierto = p.estado === 'pendiente_pago' && new Date(p.reserva_expira) > new Date();
  return {
    folio: p.folio, estado: p.estado, estado_texto: ESTADOS[p.estado], modo: p.modo, moneda: p.moneda,
    creado: p.creado, pagado_en: p.pagado_en, reserva_expira: p.reserva_expira,
    nombre: p.nombre, email: p.email, telefono: p.telefono, direccion: p.direccion,
    lineas: lineas.map(l => ({
      producto: l.producto_nombre, talla: l.talla, imagen: l.imagen, cantidad: l.cantidad,
      precio_centavos: l.precio_unitario_centavos, importe_centavos: l.importe_centavos,
    })),
    subtotal_centavos: p.subtotal_centavos, envio_centavos: p.envio_centavos, total_centavos: p.total_centavos,
    pagar_url: abierto && p.pasarela_url ? p.pasarela_url : null,
  };
}

/** Crea el pedido (reserva existencias) y, si hay pasarela, la sesión de Stripe Checkout. */
export const POST = manejar(async request => {
  exigirTienda(request);
  if (!origenPermitido(request)) throw new ErrorHttp(403, 'origen', 'Origen no permitido');
  if (!(await limitar(`ped:${ipHash(ipDe(request))}`, 10, 3600))) throw new ErrorHttp(429, 'demasiados', 'Demasiados pedidos en poco tiempo. Espera un rato.');
  const datos = await leerJson(request, 8192);
  const cliente = validarCliente(datos.cliente);
  const p = pasarela();
  if (!p.disponible && p.motivo === 'live_bloqueada') throw new ErrorHttp(503, 'pagos_reales_bloqueados', 'Los pagos reales aún no están habilitados');

  const { pedido, lineas, token } = await crearPedido({ entrada: datos.lineas, cliente, modo: p.modo });

  if (!p.disponible) {
    // Sin pasarela no hay cobro: el pedido queda pendiente y la reserva vence sola.
    return json({ ok: true, folio: pedido.folio, token, pagar_url: null, aviso: 'pasarela_no_configurada' }, 201);
  }
  try {
    const sesion = await crearSesionCheckout({ pedido, lineas, base: baseDe(request), token });
    await q(`update pedidos set pasarela = 'stripe', pasarela_sesion = $2, pasarela_url = $3, actualizado = now() where id = $1`,
      [pedido.id, sesion.id, sesion.url]);
    return json({ ok: true, folio: pedido.folio, token, pagar_url: sesion.url }, 201);
  } catch (e) {
    console.error('[stripe]', e.message);
    await liberarPedido(pedido.id, 'cancelado');
    throw new ErrorHttp(502, 'pasarela_error', 'No pudimos iniciar el pago. Tu carrito sigue intacto; intenta de nuevo.');
  }
});

export const GET = manejar(async request => {
  exigirTienda(request);
  const u = new URL(request.url);
  if (!(await limitar(`verped:${ipHash(ipDe(request))}`, 120, 600))) throw new ErrorHttp(429, 'demasiados', 'Demasiadas consultas');
  return json({ ok: true, pedido: vista(await leerPedido(u.searchParams.get('f'), u.searchParams.get('t'))) });
});
