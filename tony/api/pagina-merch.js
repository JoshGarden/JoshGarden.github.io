import { manejar, ipDe } from './_lib/http.js';
import { claveDePreviewValida, cookiePreview, esPreview, ipHash, limitar, merchAbierta, tipoInvitacion } from './_lib/seguridad.js';
import { aLaLanding, html, leerPagina } from './_lib/paginas.js';

/*
 * /merch: la tienda solo se sirve si está abierta, con invitación vigente o en vista previa.
 * /merch?acceso=<PREVIEW_KEY> deja la cookie (7 días) y redirige quitando la clave de la URL.
 * Cualquier otro caso regresa a la landing, también cuando el contador llega a cero.
 */
export const GET = manejar(async request => {
  const url = new URL(request.url);
  const acceso = url.searchParams.get('acceso');
  if (acceso) {
    const permitido = await limitar(`preview:${ipHash(ipDe(request))}`, 10, 3600);
    if (permitido && claveDePreviewValida(acceso)) {
      return new Response(null, {
        status: 303,
        headers: { location: '/merch', 'set-cookie': cookiePreview(), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
      });
    }
  }
  if (merchAbierta() || tipoInvitacion(request) || esPreview(request)) {
    return html(await leerPagina('_privado/tienda.html'), { privada: !merchAbierta() });
  }
  return aLaLanding();
});
