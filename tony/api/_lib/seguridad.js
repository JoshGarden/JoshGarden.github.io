import crypto from 'node:crypto';
import { q } from './db.js';
import { ErrorHttp } from './http.js';

export const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
export const hmac = (clave, s) => crypto.createHmac('sha256', clave).update(String(s)).digest('hex');
export const aleatorio = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');

export function igual(a, b) {
  const A = Buffer.from(String(a ?? '')), B = Buffer.from(String(b ?? ''));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}

export function ipHash(ip) {
  const sal = process.env.HASH_SAL;
  if (!sal) throw new Error('HASH_SAL no configurada');
  return hmac(sal, ip).slice(0, 32);
}

/** Cuenta una petición para `clave`; devuelve false si supera `max` en la ventana de `segundos`. */
export async function limitar(clave, max, segundos) {
  const r = await q(
    `insert into limites (clave, ventana, conteo) values ($1, now(), 1)
     on conflict (clave) do update set
       conteo  = case when limites.ventana < now() - make_interval(secs => $2) then 1 else limites.conteo + 1 end,
       ventana = case when limites.ventana < now() - make_interval(secs => $2) then now() else limites.ventana end
     returning conteo`,
    [clave, segundos],
  );
  return r.rows[0].conteo <= max;
}

export function leerCookie(request, nombre) {
  const c = request.headers.get('cookie') || '';
  for (const parte of c.split(';')) {
    const i = parte.indexOf('=');
    if (i > 0 && parte.slice(0, i).trim() === nombre) {
      try { return decodeURIComponent(parte.slice(i + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

/* ---------- Vista previa privada de la tienda ---------- */
const COOKIE = 'tony_preview';

export function esPreview(request) {
  const clave = process.env.PREVIEW_KEY;
  if (!clave) return false;
  const valor = leerCookie(request, COOKIE);
  if (!valor) return false;
  const [exp, firma] = valor.split('.');
  if (!exp || !firma || Number(exp) < Date.now() / 1000) return false;
  return igual(firma, hmac(clave, 'preview:' + exp));
}

export function claveDePreviewValida(valor) {
  const clave = process.env.PREVIEW_KEY;
  return Boolean(clave && valor && igual(valor, clave));
}

export function cookiePreview(dias = 7) {
  const exp = Math.floor(Date.now() / 1000) + dias * 86400;
  const firma = hmac(process.env.PREVIEW_KEY, 'preview:' + exp);
  return `${COOKIE}=${exp}.${firma}; Path=/; Max-Age=${dias * 86400}; HttpOnly; Secure; SameSite=Lax`;
}

const DROP_POR_DEFECTO = '2026-12-18T19:00:00-06:00';

/** Fecha del drop: DROP_AT (ISO con zona) o la fecha por defecto si no está definida. Un DROP_AT inválido devuelve null (no se muestra fecha). */
export function fechaDrop() {
  const v = (process.env.DROP_AT || DROP_POR_DEFECTO).trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(v)) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

// El interruptor se puede preparar de antemano sin dejar accesos directos antes del drop.
export const merchAbierta = () => {
  const drop = fechaDrop();
  return process.env.MERCH_ESTADO === 'abierta' && !!drop && Date.now() >= Date.parse(drop);
};

/* Invitaciones al drop. Solo se configuran hashes de enlaces aleatorios en Vercel.
 * El permiso no se hereda de la vista previa editorial ni de los parámetros UTM.
 * La firma queda ligada al entorno, a esa invitación y al límite del lanzamiento. */
const COOKIE_DROP = '__Host-tony-drop';

function ventanaInvitacion() {
  const entorno = process.env.VERCEL_ENV;
  if (!['production', 'preview'].includes(entorno) || !process.env.PREVIEW_KEY) return null;
  if (entorno === 'production' && process.env.MERCH_ESTADO !== 'abierta') return null;
  const tope = Date.parse(DROP_POR_DEFECTO);
  const limite = entorno === 'preview' ? tope : Math.min(tope, Date.parse(fechaDrop()));
  if (!Number.isFinite(limite) || Date.now() >= limite) return null;
  return { limite, entorno };
}

function firmaInvitacion(hash, ventana) {
  if (!ventana || !/^[a-f0-9]{64}$/.test(hash)) return null;
  const permitidas = (process.env.INVITACIONES_DROP_SHA256 || '').split(',');
  if (!permitidas.some(h => igual(h.trim(), hash))) return null;
  return hmac(process.env.PREVIEW_KEY, ['drop-v1', ventana.entorno, ventana.limite, hash].join(':'));
}

export function cookieInvitacion(codigo) {
  if (typeof codigo !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(codigo)) return null;
  const ventana = ventanaInvitacion();
  const hash = sha256(codigo);
  const firma = firmaInvitacion(hash, ventana);
  if (!firma) return null;
  const segundos = Math.ceil((ventana.limite - Date.now()) / 1000);
  return `${COOKIE_DROP}=${hash}.${firma}; Path=/; Max-Age=${segundos}; HttpOnly; Secure; SameSite=Lax`;
}

export function tipoInvitacion(request) {
  const valor = leerCookie(request, COOKIE_DROP);
  if (!valor || !/^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(valor)) return null;
  const ventana = ventanaInvitacion();
  const [hash, firma] = valor.split('.');
  const esperada = firmaInvitacion(hash, ventana);
  if (!esperada || !igual(esperada, firma)) return null;
  return ventana.entorno === 'production' ? 'real' : 'prueba';
}

export function exigirTienda(request) {
  if (merchAbierta()) return null;
  const invitacion = tipoInvitacion(request);
  if (invitacion || esPreview(request)) return invitacion;
  throw new ErrorHttp(403, 'tienda_cerrada', 'La tienda todavía no abre');
}

/* ---------- Acceso al estado de un pedido ---------- */
/*
 * El enlace del comprador lleva un token derivado del id del pedido con PEDIDOS_CLAVE (HMAC-SHA256):
 * se puede volver a calcular en cada reintento de correo sin guardarlo en claro (la base solo tiene su SHA-256).
 * Sin PEDIDOS_CLAVE (mínimo 32 caracteres) no se crean pedidos.
 */
export const pedidosClaveLista = () => (process.env.PEDIDOS_CLAVE || '').length >= 32;

export function tokenPedido(id) {
  if (!pedidosClaveLista()) throw new Error('PEDIDOS_CLAVE no configurada');
  return crypto.createHmac('sha256', process.env.PEDIDOS_CLAVE).update(`pedido-estado:v1:${id}`).digest('base64url').slice(0, 32);
}

/** ¿El token abre este pedido? Firma vigente, o el hash guardado al crearlo (pedidos anteriores o tras rotar la clave). */
export function tokenPedidoValido(pedido, token) {
  if (typeof token !== 'string' || token.length < 16 || token.length > 128) return false;
  if (pedidosClaveLista() && igual(token, tokenPedido(pedido.id))) return true;
  return igual(sha256(token), pedido.token_hash);
}

/** Authorization: Bearer ADMIN_KEY. */
export function esAdmin(request) {
  const clave = process.env.ADMIN_KEY;
  return Boolean(clave) && igual(request.headers.get('authorization') || '', `Bearer ${clave}`);
}

/** Quita correos y tokens largos de un texto antes de registrarlo en logs o en la base. */
export const redactar = s => String(s ?? '')
  .replace(/[^\s@<>"']+@[^\s@<>"']+/g, '[correo]')
  .replace(/[A-Za-z0-9_-]{32,}/g, '[token]');
