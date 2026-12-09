export class ErrorHttp extends Error {
  constructor(estado, codigo, mensaje, extra) {
    super(mensaje || codigo);
    this.estado = estado;
    this.codigo = codigo;
    this.extra = extra;
  }
}

const ORIGENES_BASE = [
  'https://tonyaguirre.com.mx',
  'https://www.tonyaguirre.com.mx',
  'https://tony-aguirre.vercel.app',
  'https://joshgarden.github.io',
];

export function origenes() {
  const extra = (process.env.ORIGENES || '').split(',').map(s => s.trim()).filter(Boolean);
  return [...ORIGENES_BASE, ...extra];
}

function mismoHost(request, origen) {
  try { return new URL(origen).host === request.headers.get('host'); } catch { return false; }
}

/** Origen del navegador permitido (lista fija o el mismo host que sirve la función). */
export function origenPermitido(request) {
  const o = request.headers.get('origin');
  if (!o) return false;
  return origenes().includes(o) || mismoHost(request, o);
}

export function cors(request) {
  const o = request.headers.get('origin');
  if (o && origenPermitido(request)) {
    return {
      'access-control-allow-origin': o,
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '600',
      vary: 'Origin',
    };
  }
  return { vary: 'Origin' };
}

export function json(datos, estado = 200, extra = {}) {
  return new Response(JSON.stringify(datos), {
    status: estado,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });
}

export const preflight = request => new Response(null, { status: 204, headers: cors(request) });

export async function leerJson(request, max = 8192) {
  const texto = await request.text();
  if (texto.length > max) throw new ErrorHttp(413, 'demasiado_grande', 'Solicitud demasiado grande');
  try {
    const v = JSON.parse(texto || '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v;
  } catch {
    throw new ErrorHttp(400, 'json_invalido', 'Solicitud inválida');
  }
}

export function ipDe(request) {
  return request.headers.get('x-real-ip')
    || (request.headers.get('x-forwarded-for') || '').split(',')[0].trim()
    || '0.0.0.0';
}

export function baseDe(request) {
  if (process.env.SITIO_URL) return process.env.SITIO_URL.replace(/\/$/, '');
  const u = new URL(request.url);
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || u.host;
  const proto = request.headers.get('x-forwarded-proto') || u.protocol.replace(':', '');
  return `${proto}://${host}`;
}

/** Envuelve un manejador: errores conocidos → JSON con su estado; el resto → 500 sin detalles. */
export function manejar(fn) {
  return async request => {
    try {
      return await fn(request);
    } catch (e) {
      if (e instanceof ErrorHttp) {
        return json({ ok: false, error: e.codigo, mensaje: e.message, ...(e.extra || {}) }, e.estado, cors(request));
      }
      console.error('[error]', e && e.stack || e);
      return json({ ok: false, error: 'interno', mensaje: 'Algo falló de nuestro lado. Intenta de nuevo.' }, 500, cors(request));
    }
  };
}
