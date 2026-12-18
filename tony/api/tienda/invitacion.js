import { ErrorHttp, ipDe, json, leerJson, manejar } from '../_lib/http.js';
import { cookieInvitacion, ipHash, limitar } from '../_lib/seguridad.js';
import { html, leerPagina } from '../_lib/paginas.js';

// Sin analítica ni recursos de terceros. El fragmento queda fuera del URL que recibe el servidor.
export const GET = manejar(async () => html(await leerPagina('_privado/acceso.html'), {
  privada: true,
  extra: {
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; img-src 'self'; connect-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  },
}));

export const POST = manejar(async request => {
  const origen = request.headers.get('origin');
  if (origen !== new URL(request.url).origin || !/^application\/json(\s*;|$)/i.test(request.headers.get('content-type') || '')) {
    throw new ErrorHttp(403, 'origen', 'Origen no permitido');
  }
  const { codigo } = await leerJson(request, 256) || {};
  const cookie = cookieInvitacion(codigo);
  if (!cookie) {
    if (!await limitar('invitacion:' + ipHash(ipDe(request)), 15, 600)) {
      throw new ErrorHttp(429, 'limite', 'Espera unos minutos e inténtalo de nuevo.');
    }
    throw new ErrorHttp(403, 'invitacion_invalida', 'La invitación no es válida o ya venció.');
  }
  return json({ ok: true }, 200, { 'set-cookie': cookie, 'referrer-policy': 'no-referrer' });
});
