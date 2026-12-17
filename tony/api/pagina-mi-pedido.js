import { leerPagina } from './_lib/paginas.js';

/*
 * /mi-pedido: página del estado del pedido. El folio y el token viajan en el fragmento (#f=…&t=…),
 * que el navegador no manda al servidor ni en el Referer; la página los envía por POST a /api/pedido/estado.
 * Sin datos válidos la propia página regresa a la landing. No muestra tienda ni catálogo.
 */
const CSP = [
  "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com", "img-src 'self' data:", "connect-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');

export async function GET() {
  return new Response(await leerPagina('_privado/mi-pedido.html'), {
    headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex, nofollow', 'content-security-policy': CSP,
    },
  });
}
