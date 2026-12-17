import { leerPedido } from './_lib/tienda.js';
import { aLaLanding } from './_lib/paginas.js';

/*
 * /pedido sin autorización regresa a la landing. Un enlace antiguo con folio y token válidos
 * (/pedido?f=…&t=…) se manda a /mi-pedido con los datos en el fragmento, fuera de la URL que ven servidores y terceros.
 */
export async function GET(request) {
  const u = new URL(request.url);
  const f = u.searchParams.get('f'), t = u.searchParams.get('t');
  if (f && t) {
    try {
      await leerPedido(f, t);
      return new Response(null, {
        status: 303,
        headers: { location: `/mi-pedido#f=${encodeURIComponent(f)}&t=${encodeURIComponent(t)}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
      });
    } catch { /* inválido o sin base: a la landing */ }
  }
  return aLaLanding();
}
