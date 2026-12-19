import { VENTA_CERRADA } from './cierre.js';
import { activarTarifa, validarTarifa, TARIFA, PRECIO } from './tarifa.js';
import { q, tx } from './db.js';
import { ErrorHttp } from './http.js';
import crypto from 'node:crypto';
import { aleatorio, sha256, merchAbierta, pedidosClaveLista, tokenPedido, tokenPedidoValido } from './seguridad.js';
import { configCorreo, normalizarEmail } from './correo.js';
import { firmaWebhookActiva } from './stripe.js';
import { avisoEnvio } from './plazo.js';

export const MAX_POR_LINEA = 10;
export const MAX_LINEAS = 20;
export const MINUTOS_RESERVA = 31; // Stripe exige que la sesión dure al menos 30 min.

export async function ajustesTienda(cliente) {
  const r = await (cliente || { query: q }).query("select valor from ajustes where clave='tienda_mx_v1'");
  if (r.rowCount) return validarTarifa(r.rows[0].valor);
  if (process.env.VERCEL_ENV === 'preview') return { ...TARIFA };
  if (process.env.VERCEL_ENV !== 'production') return validarTarifa(null);
  return validarTarifa(await (cliente ? activarTarifa(cliente) : tx(activarTarifa)));
}

function preciosActuales(rows) {
  // Preview verifica la nueva tarifa sin modificar los precios de producción.
  if (process.env.VERCEL_ENV !== 'preview') return rows;
  return rows.map(v => v.precio_centavos === 3500 ? { ...v, precio_centavos: PRECIO } : v);
}

export function revisarCobertura(ajustes, pais) {
  validarTarifa(ajustes);
  if (pais !== 'MX') throw new ErrorHttp(422, 'datos_invalidos', 'Solo enviamos a México', { errores: { pais: 'Solo enviamos a México' } });
}

/**
 * ¿Se puede vender esta variante en este modo?
 * - Prueba: NUNCA toca el inventario vendible; todo se trata como existencias sin confirmar.
 * - Real: hacen falta existencias confirmadas (stock no nulo) y suficientes.
 */
export const retirado = producto => producto === 'playera-ranger';

function disponibilidad(v, modo, cantidad = 1) {
  if (!v || !v.p_activo || !v.activo) return { ok: false, motivo: 'no_disponible' };
  // Modelo retirado del drop. También rige para cotizaciones, reservas y sandbox.
  if (retirado(v.pid)) return { ok: false, motivo: 'agotado', max: 0 };
  if (v.precio_centavos !== PRECIO || !['playera-tony', 'playera-tazos'].includes(v.pid)) return { ok: false, motivo: 'sin_precio' };
  if (modo === 'prueba') return { ok: true, sinConfirmar: true, max: MAX_POR_LINEA };
  if (v.stock === null) return { ok: false, motivo: 'stock_sin_confirmar' };
  if (v.stock < cantidad) return { ok: false, motivo: v.stock === 0 ? 'agotado' : 'stock_insuficiente', max: v.stock };
  return { ok: true, max: Math.min(v.stock, MAX_POR_LINEA) };
}

export async function catalogo(modo) {
  const ajustes = await ajustesTienda();
  const r = await q(
    `select p.id pid, p.nombre, p.imagen, p.descripcion, p.activo p_activo,
            v.id, v.talla, v.precio_centavos, v.stock, v.activo
       from productos p join variantes v on v.producto_id = p.id
      where p.activo and v.activo
      order by p.orden, p.id, v.orden`,
  );
  const productos = new Map();
  for (const v of preciosActuales(r.rows)) {
    if (!productos.has(v.pid)) productos.set(v.pid, { id: v.pid, nombre: v.nombre, imagen: v.imagen, descripcion: v.descripcion, variantes: [] });
    const d = disponibilidad(v, modo);
    productos.get(v.pid).variantes.push({
      id: v.id, talla: v.talla, precio_centavos: v.precio_centavos,
      disponible: d.ok, max: d.ok ? d.max : 0, sin_confirmar: Boolean(d.sinConfirmar), motivo: d.ok ? null : d.motivo,
    });
  }
  return { ...ajustes, cobertura_definida: Boolean(ajustes.paises_envio), modo, productos: [...productos.values()] };
}

/** Normaliza el carrito recibido: ids válidos, cantidades enteras, líneas repetidas sumadas. */
export function normalizarLineas(entrada) {
  if (!Array.isArray(entrada)) throw new ErrorHttp(400, 'carrito_invalido', 'Carrito inválido');
  const mapa = new Map();
  for (const l of entrada) {
    const id = typeof l?.variante === 'string' ? l.variante.trim() : '';
    const n = Number(l?.cantidad);
    if (!/^[a-z0-9-]{1,64}$/.test(id) || !Number.isInteger(n) || n < 1 || n > MAX_POR_LINEA) {
      throw new ErrorHttp(400, 'linea_invalida', 'Hay un artículo inválido en el carrito');
    }
    mapa.set(id, (mapa.get(id) || 0) + n);
  }
  if (mapa.size === 0) throw new ErrorHttp(400, 'carrito_vacio', 'Tu carrito está vacío');
  if (mapa.size > MAX_LINEAS) throw new ErrorHttp(400, 'demasiadas_lineas', 'Demasiados artículos distintos');
  for (const [id, n] of mapa) if (n > MAX_POR_LINEA) throw new ErrorHttp(400, 'cantidad_maxima', `Máximo ${MAX_POR_LINEA} piezas por talla`, { variante: id });
  return [...mapa].map(([variante, cantidad]) => ({ variante, cantidad }));
}

const LECTURA_VARIANTES = `select v.id, v.talla, v.precio_centavos, v.stock, v.activo,
        p.id pid, p.nombre, p.imagen, p.activo p_activo
   from variantes v join productos p on p.id = v.producto_id where v.id = any($1)`;

/** Precios, existencias y sumas calculados SIEMPRE en el servidor. */
export async function cotizar(entrada, modo) {
  const lineasIn = normalizarLineas(entrada);
  const ajustes = await ajustesTienda();
  const r = await q(LECTURA_VARIANTES, [lineasIn.map(l => l.variante)]);
  const porId = new Map(preciosActuales(r.rows).map(v => [v.id, v]));
  let subtotal = 0;
  const problemas = [];
  const lineas = lineasIn.map(({ variante, cantidad }) => {
    const v = porId.get(variante);
    const d = disponibilidad(v, modo, cantidad);
    if (!d.ok) problemas.push({ variante, motivo: d.motivo, max: d.max ?? 0 });
    const importe = d.ok ? v.precio_centavos * cantidad : 0;
    subtotal += importe;
    return {
      variante, cantidad,
      producto: v?.nombre ?? null, imagen: v?.imagen ?? null, talla: v?.talla ?? null,
      precio_centavos: v?.precio_centavos ?? null, importe_centavos: importe,
      disponible: d.ok, max: d.ok ? d.max : (d.max ?? 0), sin_confirmar: Boolean(d.sinConfirmar), motivo: d.ok ? null : d.motivo,
    };
  });
  const hayEnvio = lineas.some(l => l.disponible);
  const envio = hayEnvio ? ajustes.envio_centavos : 0;
  return {
    modo, moneda: ajustes.moneda, envio_descripcion: ajustes.envio_descripcion,
    aviso_envio: hayEnvio ? avisoEnvio(modo) : null,
    lineas, subtotal_centavos: subtotal, envio_centavos: envio, total_centavos: subtotal + envio, problemas,
  };
}

const CAMPOS_DIRECCION = ['calle', 'colonia', 'ciudad', 'estado', 'cp', 'pais', 'referencias'];

/** Código postal según el país (los que no conocemos: 3 a 10 letras, números, espacio o guion). */
const FORMATOS_CP = { MX: /^\d{5}$/, US: /^\d{5}(-\d{4})?$/, CA: /^[A-Z]\d[A-Z] ?\d[A-Z]\d$/ };
export function cpValido(cp, pais) {
  return (FORMATOS_CP[pais] || /^[A-Z0-9][A-Z0-9 -]{1,8}[A-Z0-9]$/).test(cp.toUpperCase());
}

/**
 * Configuración que falta para aceptar pedidos en este contexto (lista vacía = se puede).
 * - Siempre: PEDIDOS_CLAVE (enlace firmado del pedido).
 * - Modo real (público o vista previa): pagos reales habilitados y STRIPE_WEBHOOK_SECRET; la cobertura y el stock se revisan al crear el pedido.
 * - Público (Merch abierta, sin vista previa): además modo real y correo activo para cualquier comprador.
 *   Con clave de prueba, sin clave o con el correo restringido, el público no puede comprar ni apartar.
 */
export function faltantesCompra({ publico, pasarela, invitacion = null }) {
  // La preventa exige todas las mismas comprobaciones que la tienda abierta.
  if (invitacion === 'real') publico = true;
  const f = [];
  if (VENTA_CERRADA) f.push('venta cerrada (sold out)');
  if (invitacion && (!pasarela.disponible || pasarela.modo !== invitacion)) f.push('modo de pago de la invitación');
  if (!pedidosClaveLista()) f.push('PEDIDOS_CLAVE');
  if (pasarela.motivo === 'entorno_no_productivo') f.push('clave de prueba para este entorno');
  if (pasarela.motivo === 'clave_invalida') f.push('clave de Stripe inválida');
  // Una cookie de vista previa no autoriza apartar mercancía ni cobrar antes de la apertura.
  if (!publico && pasarela.modo === 'real' && !merchAbierta()) f.push('apertura de ventas');
  if (pasarela.motivo === 'live_bloqueada') f.push('PAGOS_REALES');
  const paypal = pasarela.proveedor === 'paypal';
  if (paypal && (!pasarela.disponible || invitacion)) f.push('PayPal no disponible');
  if (!paypal && pasarela.modo === 'real' && !firmaWebhookActiva()) f.push('STRIPE_WEBHOOK_SECRET');
  if (publico) {
    if (!paypal && !pasarela.disponible) f.push('STRIPE_SECRET_KEY');
    else if (pasarela.modo !== 'real') f.push(paypal ? 'PayPal de prueba' : 'STRIPE_SECRET_KEY live (hay una clave de prueba)');
    if (!paypal && !firmaWebhookActiva() && !f.includes('STRIPE_WEBHOOK_SECRET')) f.push('STRIPE_WEBHOOK_SECRET');
    const c = configCorreo();
    if (!c.activo || !c.remitente || !c.proveedor) f.push('correo (CORREO_ACTIVO, CORREO_REMITENTE y proveedor)');
    else if (c.soloA.length) f.push('CORREO_SOLO_A vacío (hoy restringe destinatarios)');
  }
  return f;
}

/** Contexto de quien compra: público solo si la Merch está abierta y no trae vista previa. */
export const esPublico = (preview) => merchAbierta() && !preview;

export function validarCliente(c) {
  const texto = (v, max) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
  const nombre = texto(c?.nombre, 120);
  const email = String(c?.email ?? '').trim().slice(0, 254);
  const telefono = texto(c?.telefono, 30);
  const digitos = telefono.replace(/\D/g, '');
  const d = c?.direccion || {};
  const direccion = Object.fromEntries(CAMPOS_DIRECCION.map(k => [k, texto(d[k], k === 'referencias' ? 200 : 120)]));
  const errores = {};
  if (nombre.length < 2) errores.nombre = 'Escribe tu nombre';
  if (!emailValido(email)) errores.email = 'Escribe un correo válido';
  if (!telefono) errores.telefono = 'Escribe un teléfono para la paquetería';
  else if (!/^\+?[\d\s().-]+$/.test(telefono) || digitos.length < 8 || digitos.length > 15) errores.telefono = 'Teléfono inválido (8 a 15 dígitos, con lada)';
  direccion.pais = direccion.pais.toUpperCase();
  if (direccion.pais !== 'MX') errores.pais = 'Solo enviamos a México';
  const requeridos = ['calle', 'ciudad', 'estado', 'cp', ...(direccion.pais === 'MX' ? ['colonia'] : [])];
  for (const k of requeridos) if (!direccion[k]) errores[k] = 'Requerido';
  if (direccion.calle && (direccion.calle.length < 4 || !/\d|\bs\/?n\b/i.test(direccion.calle))) errores.calle = 'Incluye el número (o «S/N»)';
  if (direccion.ciudad && direccion.ciudad.length < 2) errores.ciudad = 'Requerido';
  if (direccion.estado && direccion.estado.length < 2) errores.estado = 'Requerido';
  if (direccion.cp && !errores.pais && !cpValido(direccion.cp, direccion.pais)) errores.cp = 'Código postal inválido para ese país';
  else if (direccion.cp) direccion.cp = direccion.cp.toUpperCase();
  if (Object.keys(errores).length) throw new ErrorHttp(422, 'datos_invalidos', 'Revisa los datos de envío', { errores });
  return { nombre, email, telefono, direccion };
}

export function emailValido(email) {
  const e = normalizarEmail(email);
  if (e.length > 254) return false;
  const m = e.match(/^([^\s@"<>(),;:\\[\]]{1,64})@((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})$/);
  return Boolean(m) && !m[1].startsWith('.') && !m[1].endsWith('.') && !m[1].includes('..');
}

const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function folioNuevo() {
  const b = Buffer.from(aleatorio(8), 'base64url');
  return 'TA-' + [...b.subarray(0, 6)].map(x => ALFABETO[x % ALFABETO.length]).join('');
}

/** Reserva existencias y crea el pedido en una sola transacción. */
export async function crearPedido({ entrada, cliente, modo }) {
  const lineasIn = normalizarLineas(entrada);
  // El id se fija aquí para derivar el token firmado; la base solo guarda su SHA-256.
  const id = crypto.randomUUID();
  const token = tokenPedido(id);
  return tx(async c => {
    const ajustes = await ajustesTienda(c);
    revisarCobertura(ajustes, cliente.direccion.pais);
    const r = await c.query(LECTURA_VARIANTES + ' for update of v', [lineasIn.map(l => l.variante)]);
    const porId = new Map(preciosActuales(r.rows).map(v => [v.id, v]));
    const lineas = [];
    const problemas = [];
    for (const { variante, cantidad } of lineasIn) {
      const v = porId.get(variante);
      const d = disponibilidad(v, modo, cantidad);
      if (!d.ok) { problemas.push({ variante, motivo: d.motivo, max: d.max ?? 0 }); continue; }
      lineas.push({
        variante_id: v.id, producto_nombre: v.nombre, talla: v.talla, imagen: v.imagen, cantidad,
        precio_unitario_centavos: v.precio_centavos, importe_centavos: v.precio_centavos * cantidad,
        descontar: modo === 'real', // en prueba jamás se aparta inventario vendible
      });
    }
    if (problemas.length) throw new ErrorHttp(409, 'carrito_cambio', 'Algunos artículos ya no están disponibles', { problemas });
    for (const l of lineas) {
      if (l.descontar) await c.query('update variantes set stock = stock - $2 where id = $1', [l.variante_id, l.cantidad]);
    }
    const subtotal = lineas.reduce((s, l) => s + l.importe_centavos, 0);
    const total = subtotal + ajustes.envio_centavos;
    let pedido;
    for (let intento = 0; !pedido; intento++) {
      await c.query('savepoint folio');
      try {
        const p = await c.query(
          `insert into pedidos (id, folio, token_hash, estado, modo, email, nombre, telefono, direccion,
                               subtotal_centavos, envio_centavos, total_centavos, moneda, reserva_expira)
           values ($13, $1, $2, 'pendiente_pago', $3, $4, $5, $6, $7, $8, $9, $10, $11, now() + make_interval(mins => $12))
           returning *`,
          [folioNuevo(), sha256(token), modo, cliente.email, cliente.nombre, cliente.telefono, cliente.direccion,
            subtotal, ajustes.envio_centavos, total, ajustes.moneda, MINUTOS_RESERVA, id],
        );
        pedido = p.rows[0];
      } catch (e) {
        if (e.code !== '23505' || intento > 3) throw e; // folio repetido: otro intento
        await c.query('rollback to savepoint folio');
      }
    }
    for (const l of lineas) {
      await c.query(
        `insert into pedido_lineas (pedido_id, variante_id, producto_nombre, talla, imagen, cantidad,
                                    precio_unitario_centavos, importe_centavos, stock_descontado)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [pedido.id, l.variante_id, l.producto_nombre, l.talla, l.imagen, l.cantidad, l.precio_unitario_centavos, l.importe_centavos, l.descontar],
      );
    }
    return { pedido, lineas, token };
  });
}

/** Devuelve las existencias de un pedido pendiente y lo marca con `estadoFinal`. Idempotente. */
export async function liberarPedido(pedidoId, estadoFinal = 'expirado', cliente) {
  const trabajo = async c => {
    const r = await c.query(
      `update pedidos set estado = $2, actualizado = now() where id = $1 and estado = 'pendiente_pago' returning id`,
      [pedidoId, estadoFinal],
    );
    if (!r.rowCount) return false;
    await c.query(
      `update variantes v set stock = v.stock + l.cantidad
         from pedido_lineas l where l.pedido_id = $1 and l.variante_id = v.id and l.stock_descontado and v.stock is not null`,
      [pedidoId],
    );
    await c.query('update pedido_lineas set stock_descontado = false where pedido_id = $1', [pedidoId]);
    return true;
  };
  return cliente ? trabajo(cliente) : tx(trabajo);
}

/**
 * ¿La sesión de Stripe es la de este pedido y del mismo modo? Basta para liberar por vencimiento o fallo.
 * livemode: valores booleanos vistos (evento y sesión). Sin ninguno, o con alguno distinto al modo del pedido, no cuadra.
 */
export function diferenciasSesion(p, { sesionId, livemode }) {
  const d = [];
  if (!p.pasarela_sesion || p.pasarela_sesion !== sesionId) d.push(`sesión ${sesionId || '—'} ≠ ${p.pasarela_sesion || 'ninguna'}`);
  const modos = (Array.isArray(livemode) ? livemode : [livemode]).filter(v => v !== undefined);
  if (!modos.length || modos.some(v => v !== (p.modo === 'real'))) d.push(`livemode=${JSON.stringify(livemode)} en pedido de modo ${p.modo}`);
  return d;
}

/**
 * Para CONFIRMAR un pago, además de la sesión y el modo, el importe y la moneda son obligatorios:
 * amount_total debe ser un entero igual al total del pedido y currency debe venir y coincidir.
 * Un aviso sin importe (ausente, null o no numérico) o sin moneda nunca confirma una compra.
 */
function diferenciasPago(p, { sesionId, livemode, total, moneda }) {
  const d = diferenciasSesion(p, { sesionId, livemode });
  if (!Number.isInteger(total) || total !== p.total_centavos) d.push(`importe ${JSON.stringify(total ?? null)} ≠ ${p.total_centavos}`);
  if (typeof moneda !== 'string' || !moneda || moneda.toLowerCase() !== p.moneda) d.push(`moneda ${JSON.stringify(moneda ?? null)} ≠ ${p.moneda}`);
  return d;
}

/**
 * Procesa una captura verificada en MXN o el webhook firmado de una compra anterior.
 * Solo queda «pagado» si coinciden sesión, modo, importe y moneda (y, en real, hay existencias).
 * Cualquier discrepancia deja el pedido «en_revision»: NO es compra confirmada, no se envía correo
 * de pagado ni se surte; el inventario apartado se conserva hasta revisarlo.
 */
export async function marcarPagado(c, { pedidoId, sesionId, pagoId, total, moneda, livemode, capturaValidada = false, proveedor = 'stripe' }) {
  const r = await c.query('select * from pedidos where id = $1 for update', [pedidoId]);
  const p = r.rows[0];
  if (!p) return 'pedido_inexistente';
  if ((p.pasarela || 'stripe') !== proveedor) return 'pasarela_distinta';
  if (p.estado === 'pagado') return 'ya_pagado';
  if (p.estado === 'en_revision') return 'ya_en_revision';
  // Una sesión completada con autorización manual no acredita la captura.
  if (p.moneda === 'mxn' && !capturaValidada) return 'esperando_captura_mx';
  const problemas = diferenciasPago(p, { sesionId, livemode, total, moneda });
  // Reserva ya liberada (vencida/cancelada) en modo real: hay que volver a tomar existencias.
  if (!problemas.length && p.estado !== 'pendiente_pago' && p.modo === 'real') {
    const lineas = await c.query('select * from pedido_lineas where pedido_id = $1', [pedidoId]);
    for (const l of lineas.rows) {
      const u = await c.query(
        `update variantes set stock = stock - $2 where id = $1 and stock is not null and stock >= $2 returning id`,
        [l.variante_id, l.cantidad],
      );
      if (u.rowCount) await c.query('update pedido_lineas set stock_descontado = true where pedido_id = $1 and variante_id = $2', [pedidoId, l.variante_id]);
      else problemas.push(`sin existencias para ${l.variante_id} tras vencer la reserva`);
    }
  }
  if (problemas.length) {
    await c.query(
      `update pedidos set estado = 'en_revision', actualizado = now(), pasarela_pago = coalesce($2, pasarela_pago),
              requiere_revision = $3
        where id = $1`,
      [pedidoId, pagoId, `Pago avisado por ${proveedor === 'paypal' ? 'PayPal' : 'Stripe'} que no cuadra: ${problemas.join('; ')}`.slice(0, 1000)],
    );
    return 'en_revision';
  }
  await c.query(
    `update pedidos set estado = 'pagado', pagado_en = now(), actualizado = now(),
            pasarela = $3, pasarela_pago = $2, requiere_revision = null
      where id = $1`,
    [pedidoId, pagoId, proveedor],
  );
  return 'pagado';
}

/** Libera un pedido por aviso de Stripe (sesión vencida o pago fallido) solo si la sesión y el modo son los suyos. */
export async function liberarPorPasarela(c, { pedidoId, sesionId, livemode }) {
  const r = await c.query('select * from pedidos where id = $1 for update', [pedidoId]);
  const p = r.rows[0];
  if (!p) return 'pedido_inexistente';
  if (p.estado !== 'pendiente_pago') return 'sin_cambio';
  if (p.pasarela === 'paypal') return 'pasarela_distinta';
  if (diferenciasSesion(p, { sesionId, livemode }).length) return 'sesion_distinta';
  return (await liberarPedido(pedidoId, 'expirado', c)) ? 'liberado' : 'sin_cambio';
}

export const lineasDe = async (pedidoId, cliente = { query: q }) =>
  (await cliente.query('select * from pedido_lineas where pedido_id = $1 order by producto_nombre, talla', [pedidoId])).rows;

/** Pedido por folio + token (firmado o legado). Cualquier fallo responde igual: «no encontrado». */
export async function leerPedido(folio, token) {
  const nada = new ErrorHttp(404, 'no_encontrado', 'No encontramos ese pedido. Revisa que el enlace esté completo.');
  if (!/^TA-[A-Z0-9]{6}$/.test(String(folio || '')) || typeof token !== 'string') throw nada;
  const p = (await q('select * from pedidos where folio = $1', [folio])).rows[0];
  if (!p || !tokenPedidoValido(p, token)) throw nada;
  return { pedido: p, lineas: await lineasDe(p.id) };
}

/* ---------- Preparación y envío (los registra un administrador; nada se simula) ---------- */
export const ETAPAS_ENVIO = ['pendiente', 'preparando', 'enviado', 'entregado'];

/** Enlace privado al estado del pedido, siempre en el dominio oficial. */
export const SITIO_OFICIAL = 'https://tonyaguirre.com.mx';
export const enlacePedido = p => `${SITIO_OFICIAL}/mi-pedido#f=${encodeURIComponent(p.folio)}&t=${encodeURIComponent(tokenPedido(p.id))}`;
