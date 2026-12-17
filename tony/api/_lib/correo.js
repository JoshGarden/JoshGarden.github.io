import { q } from './db.js';
import { redactar } from './seguridad.js';

/*
 * Correo saliente con dos proveedores intercambiables:
 *   - Resend por API  (RESEND_API_KEY)
 *   - SMTP            (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_SECURE)
 * Nada sale si CORREO_ACTIVO no es "1". Con CORREO_SOLO_A (lista separada por comas)
 * solo se envía a esas direcciones: el resto queda «pendiente», sin simular envío.
 */

export const normalizarEmail = e => String(e ?? '').trim().toLowerCase();

export function configCorreo() {
  const proveedor = process.env.RESEND_API_KEY ? 'resend' : process.env.SMTP_HOST ? 'smtp' : null;
  return {
    activo: process.env.CORREO_ACTIVO === '1',
    remitente: process.env.CORREO_REMITENTE || '',
    responderA: process.env.CORREO_RESPONDER_A || '',
    soloA: (process.env.CORREO_SOLO_A || '').split(',').map(normalizarEmail).filter(Boolean),
    proveedor,
  };
}

export function puedeEnviarA(email) {
  const c = configCorreo();
  if (!c.activo || !c.remitente || !c.proveedor) return false;
  return c.soloA.length === 0 || c.soloA.includes(normalizarEmail(email));
}

async function enviarResend({ para, asunto, html, texto, idem }) {
  const c = configCorreo();
  const base = (process.env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/$/, '');
  const r = await fetch(`${base}/emails`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'content-type': 'application/json',
      'idempotency-key': idem,
    },
    body: JSON.stringify({
      from: c.remitente, to: [para], subject: asunto, html, text: texto,
      ...(c.responderA ? { reply_to: c.responderA } : {}),
    }),
    signal: AbortSignal.timeout(10000),
  });
  const cuerpo = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`resend ${r.status}: ${cuerpo.message || cuerpo.name || 'error'}`.slice(0, 300));
  return cuerpo.id || null;
}

let transporte;
async function enviarSmtp({ para, asunto, html, texto, idem }) {
  const c = configCorreo();
  if (!transporte) {
    const nodemailer = (await import('nodemailer')).default;
    const puerto = Number(process.env.SMTP_PORT || 465);
    transporte = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: puerto,
      secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === '1' : puerto === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
    });
  }
  const dominio = (c.remitente.match(/@([^>\s]+)/) || [])[1] || 'tonyaguirre.com.mx';
  const info = await transporte.sendMail({
    from: c.remitente, to: para, subject: asunto, html, text: texto,
    ...(c.responderA ? { replyTo: c.responderA } : {}),
    messageId: `<${idem}@${dominio}>`,
  });
  return info.messageId || null;
}

export async function enviar(mensaje) {
  const { proveedor } = configCorreo();
  if (proveedor === 'resend') return enviarResend(mensaje);
  if (proveedor === 'smtp') return enviarSmtp(mensaje);
  throw new Error('sin proveedor de correo');
}

const TABLAS = new Set(['suscriptores', 'pedidos']);

/**
 * Reclama la fila (pendiente / fallida / «enviando» atascada), envía y deja el resultado.
 * El reclamo atómico evita dos envíos simultáneos; la clave de idempotencia por fila evita
 * que un reintento tras un corte duplique el correo en Resend.
 */
export async function procesarCorreo(tabla, id, construir, { permitirPendiente = true } = {}) {
  if (!TABLAS.has(tabla)) throw new Error('tabla no permitida');
  const estados = permitirPendiente ? `('pendiente','fallido')` : `('fallido')`;
  const r = await q(
    `update ${tabla} set correo_estado = 'enviando', correo_reclamado = now(), correo_intentos = correo_intentos + 1
      where id = $1 and correo_intentos < 6
        and (correo_estado in ${estados}
             or (correo_estado = 'enviando' and correo_reclamado < now() - interval '10 minutes'))
      returning *`,
    [id],
  );
  if (!r.rowCount) return { estado: 'sin_cambio' };
  const fila = r.rows[0];
  try {
    const m = construir(fila);
    if (!puedeEnviarA(m.para)) {
      await q(`update ${tabla} set correo_estado = 'pendiente', correo_intentos = correo_intentos - 1 where id = $1`, [id]);
      return { estado: 'pendiente' };
    }
    const proveedorId = await enviar({ ...m, idem: `${tabla}-${id}` });
    await q(
      `update ${tabla} set correo_estado = 'enviado', correo_enviado = now(), correo_error = null, correo_proveedor_id = $2 where id = $1`,
      [id, proveedorId],
    );
    return { estado: 'enviado' };
  } catch (e) {
    const motivo = redactar(e.message || e).slice(0, 500);
    await q(`update ${tabla} set correo_estado = 'fallido', correo_error = $2 where id = $1`, [id, motivo]);
    console.error('[correo]', tabla, id, motivo);
    return { estado: 'fallido' };
  }
}
