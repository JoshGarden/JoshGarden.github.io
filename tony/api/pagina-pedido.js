import { manejar } from './_lib/http.js';
import { esPreview, merchAbierta } from './_lib/seguridad.js';
import { aLaLanding, html, leerPagina } from './_lib/paginas.js';

export const GET = manejar(async request => {
  if (merchAbierta() || esPreview(request)) return html(await leerPagina('_privado/pedido.html'), { privada: true });
  return aLaLanding();
});
