import { manejar } from './_lib/http.js';
import { esPreview, merchAbierta } from './_lib/seguridad.js';
import { html, leerPagina } from './_lib/paginas.js';

export const GET = manejar(async request => {
  if (merchAbierta() || esPreview(request)) return html(await leerPagina('_privado/pedido.html'), { privada: true });
  return html(await leerPagina('merch.html'));
});
