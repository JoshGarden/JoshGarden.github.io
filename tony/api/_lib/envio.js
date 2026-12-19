import { q, tx } from './db.js';
import { ErrorHttp } from './http.js';
import { ETAPAS_ENVIO, lineasDe } from './tienda.js';
import { avisoEnvio } from './plazo.js';

/*
 * Estado del pedido para el comprador y registro de preparación/envío por un administrador.
 * Solo se muestra lo que está registrado, con su fecha real: no hay etapas simuladas ni avisos automáticos.
 * Las columnas envio_* llegan con la migración del 17 dic; sin ellas el pedido se muestra «sin registrar».
 */

const PAGO = {
  pendiente_pago: { texto: 'Pendiente de pago', detalle: 'Todavía no recibimos la confirmación de pago de Stripe.' },
  pagado: { texto: 'Pagado', detalle: 'Stripe confirmó tu pago.' },
  en_revision: { texto: 'Pago en revisión', detalle: 'Recibimos un aviso de pago que tenemos que revisar antes de confirmar tu pedido. Te escribiremos; no pagues de nuevo.' },
  expirado: { texto: 'Vencido', detalle: 'El pago no se completó a tiempo y el pedido ya no está activo. No se te cobró.' },
  cancelado: { texto: 'Cancelado', detalle: 'Este pedido se canceló y no está activo.' },
};

const ENVIO = {
  pendiente: 'Aún no registramos la preparación de tu pedido.',
  preparando: 'Tu pedido está en preparación.',
  enviado: 'Tu pedido salió a envío.',
  entregado: 'La paquetería registró tu pedido como entregado.',
};

const enmascararCorreo = e => {
  const [u, d] = String(e || '').split('@');
  return d ? `${u.slice(0, 1)}${'•'.repeat(Math.max(2, Math.min(u.length - 1, 6)))}@${d}` : '';
};

/**
 * Lo que ve quien tiene el enlace del pedido. Sin calle, teléfono ni correo completo:
 * si el enlace se reenvía, no expone la dirección exacta ni los datos de contacto.
 */
export function vistaComprador({ pedido: p, lineas }) {
  const pagado = p.estado === 'pagado' && !p.requiere_revision;
  const abierto = p.moneda === 'mxn' && p.estado === 'pendiente_pago' && new Date(p.reserva_expira) > new Date();
  const etapa = ETAPAS_ENVIO.includes(p.envio_estado) ? p.envio_estado : 'pendiente';
  const registro = [
    ['preparando', 'En preparación', p.envio_preparando_en],
    ['enviado', 'Enviado', p.envio_enviado_en],
    ['entregado', 'Entregado', p.envio_entregado_en],
  ].filter(([, , fecha]) => fecha).map(([clave, texto, fecha]) => ({ clave, texto, fecha }));
  const d = p.direccion || {};
  return {
    folio: p.folio, modo: p.modo, moneda: p.moneda, creado: p.creado,
    pago: { estado: p.estado, texto: PAGO[p.estado]?.texto || p.estado, detalle: (PAGO[p.estado]?.detalle || '').replace('Stripe',p.pasarela === 'paypal' ? 'PayPal' : 'Stripe'), pagado_en: p.pagado_en },
    envio: pagado ? {
      estado: etapa, texto: ENVIO[etapa], registro,
      aviso_envio: etapa === 'pendiente' || etapa === 'preparando' ? avisoEnvio(p.modo) : null,
      paqueteria: etapa === 'enviado' || etapa === 'entregado' ? p.envio_paqueteria || null : null,
      guia: etapa === 'enviado' || etapa === 'entregado' ? p.envio_guia || null : null,
      rastreo_url: (etapa === 'enviado' || etapa === 'entregado') && /^https:\/\//.test(p.envio_rastreo_url || '') ? p.envio_rastreo_url : null,
    } : null,
    destino: { nombre: p.nombre, ciudad: d.ciudad || '', estado: d.estado || '', pais: d.pais || '' },
    correo: enmascararCorreo(p.email),
    // Solo se dice que el comprobante salió si Resend lo aceptó (correo_estado = 'enviado').
    comprobante_enviado: p.correo_estado === 'enviado',
    lineas: lineas.map(l => ({
      producto: l.producto_nombre, talla: l.talla, imagen: l.imagen, cantidad: l.cantidad,
      precio_centavos: l.precio_unitario_centavos, importe_centavos: l.importe_centavos,
    })),
    subtotal_centavos: p.subtotal_centavos, envio_centavos: p.envio_centavos, total_centavos: p.total_centavos,
    reserva_expira: abierto ? p.reserva_expira : null,
    pagar_url: abierto && p.pasarela_url ? p.pasarela_url : null,
  };
}

/* ---------- Administración ---------- */

const texto = (v, max) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);

/** Valida la actualización que manda el administrador. */
export function validarEnvio(e) {
  const errores = {};
  const estado = String(e?.estado || '');
  if (!ETAPAS_ENVIO.includes(estado)) errores.estado = `Usa uno de: ${ETAPAS_ENVIO.join(', ')}`;
  const paqueteria = texto(e?.paqueteria, 60) || null;
  const guia = texto(e?.guia, 80) || null;
  const rastreo = texto(e?.rastreo_url, 500) || null;
  if (guia && !/^[A-Za-z0-9 ._/-]+$/.test(guia)) errores.guia = 'Solo letras, números, espacio, punto, guion o diagonal';
  if (rastreo) {
    try { if (new URL(rastreo).protocol !== 'https:') throw 0; } catch { errores.rastreo_url = 'Debe ser una URL https://'; }
  }
  if ((estado === 'enviado' || estado === 'entregado') && !paqueteria) errores.paqueteria = 'Indica la paquetería';
  if (Object.keys(errores).length) throw new ErrorHttp(422, 'datos_invalidos', 'Revisa los datos del envío', { errores });
  return { estado, paqueteria, guia, rastreo_url: rastreo, corregir: e?.corregir === true, nota: texto(e?.nota, 300) || null };
}

/**
 * Registra una etapa real. Solo pedidos pagados y validados. Avanzar es libre; retroceder exige corregir: true
 * (por ejemplo, si se marcó «enviado» por error) y borra las fechas de las etapas posteriores.
 * Cada cambio queda en pedido_envio_historial.
 */
export async function actualizarEnvio(folio, datos) {
  if (!/^TA-[A-Z0-9]{6}$/.test(String(folio || ''))) throw new ErrorHttp(404, 'no_encontrado', 'Folio inexistente');
  return tx(async c => {
    const p = (await c.query('select * from pedidos where folio = $1 for update', [folio])).rows[0];
    if (!p) throw new ErrorHttp(404, 'no_encontrado', 'Folio inexistente');
    if (p.estado !== 'pagado' || p.requiere_revision) throw new ErrorHttp(409, 'no_pagado', 'Solo se registra el envío de pedidos pagados y validados');
    const antes = ETAPAS_ENVIO.indexOf(p.envio_estado || 'pendiente'), despues = ETAPAS_ENVIO.indexOf(datos.estado);
    if (despues < antes && !datos.corregir) throw new ErrorHttp(409, 'retroceso', `El pedido ya está «${p.envio_estado}»; para regresar a «${datos.estado}» manda corregir: true`);
    const fecha = (etapa, actual) => (despues >= ETAPAS_ENVIO.indexOf(etapa) ? (actual || 'ahora') : null);
    const r = await c.query(
      `update pedidos set envio_estado = $2,
              envio_preparando_en = case when $3::text is null then null when $3 = 'ahora' then now() else envio_preparando_en end,
              envio_enviado_en    = case when $4::text is null then null when $4 = 'ahora' then now() else envio_enviado_en end,
              envio_entregado_en  = case when $5::text is null then null when $5 = 'ahora' then now() else envio_entregado_en end,
              envio_paqueteria = case when $2 in ('enviado','entregado') then coalesce($6, envio_paqueteria) else envio_paqueteria end,
              envio_guia       = case when $2 in ('enviado','entregado') then coalesce($7, envio_guia) else envio_guia end,
              envio_rastreo_url = case when $2 in ('enviado','entregado') then coalesce($8, envio_rastreo_url) else envio_rastreo_url end,
              envio_actualizado = now(), actualizado = now()
        where id = $1 returning *`,
      [p.id, datos.estado,
        fecha('preparando', p.envio_preparando_en && 'conservar'), fecha('enviado', p.envio_enviado_en && 'conservar'), fecha('entregado', p.envio_entregado_en && 'conservar'),
        datos.paqueteria, datos.guia, datos.rastreo_url],
    );
    await c.query(
      `insert into pedido_envio_historial (pedido_id, estado, paqueteria, guia, rastreo_url, nota) values ($1, $2, $3, $4, $5, $6)`,
      [p.id, datos.estado, datos.paqueteria, datos.guia, datos.rastreo_url, datos.nota],
    );
    return resumenAdmin(r.rows[0]);
  });
}

export const resumenAdmin = p => ({
  folio: p.folio, estado: p.estado, modo: p.modo, pagado_en: p.pagado_en, total_centavos: p.total_centavos, moneda: p.moneda,
  envio: {
    estado: p.envio_estado || 'pendiente', paqueteria: p.envio_paqueteria || null, guia: p.envio_guia || null, rastreo_url: p.envio_rastreo_url || null,
    preparando_en: p.envio_preparando_en || null, enviado_en: p.envio_enviado_en || null, entregado_en: p.envio_entregado_en || null,
  },
});

/** Detalle completo para surtir (incluye dirección y contacto): solo con ADMIN_KEY. */
export async function detalleAdmin(folio) {
  if (!/^TA-[A-Z0-9]{6}$/.test(String(folio || ''))) throw new ErrorHttp(404, 'no_encontrado', 'Folio inexistente');
  const p = (await q('select * from pedidos where folio = $1', [folio])).rows[0];
  if (!p) throw new ErrorHttp(404, 'no_encontrado', 'Folio inexistente');
  const historial = (await q('select estado, paqueteria, guia, rastreo_url, nota, creado from pedido_envio_historial where pedido_id = $1 order by creado', [p.id])).rows;
  return {
    ...resumenAdmin(p), requiere_revision: p.requiere_revision,
    cliente: { nombre: p.nombre, email: p.email, telefono: p.telefono, direccion: p.direccion },
    lineas: (await lineasDe(p.id)).map(l => ({ variante: l.variante_id, producto: l.producto_nombre, talla: l.talla, cantidad: l.cantidad })),
    historial,
  };
}

/** Pedidos pagados que faltan por entregar, sin datos personales. */
export async function pendientesAdmin(modo = 'real') {
  if (!['real', 'prueba'].includes(modo)) throw new ErrorHttp(422, 'modo_invalido', 'Elige real o prueba');
  const r = await q(
    `select * from pedidos where modo = $1 and estado = 'pagado' and requiere_revision is null and coalesce(envio_estado, 'pendiente') <> 'entregado'
      order by pagado_en limit 200`, [modo],
  );
  return r.rows.map(resumenAdmin);
}
