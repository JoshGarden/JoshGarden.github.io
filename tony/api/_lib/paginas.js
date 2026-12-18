import { readFile } from 'node:fs/promises';

const cache = new Map();

// Rutas literales para que el empaquetador de cada función detecte los HTML
// también al desplegar desde el subdirectorio tony/ del repositorio.
const plantillas = new Map([
  ['_privado/acceso.html', () => readFile(new URL('../../_privado/acceso.html', import.meta.url), 'utf8')],
  ['_privado/tienda.html', () => readFile(new URL('../../_privado/tienda.html', import.meta.url), 'utf8')],
  ['_privado/mi-pedido.html', () => readFile(new URL('../../_privado/mi-pedido.html', import.meta.url), 'utf8')],
]);

export async function leerPagina(relativa) {
  if (!plantillas.has(relativa)) throw new Error('Plantilla no reconocida');
  if (!cache.has(relativa)) cache.set(relativa, await plantillas.get(relativa)());
  return cache.get(relativa);
}

/** Con la tienda cerrada, sus páginas regresan a la landing. Temporal y sin caché: se podrá abrir después. */
export const aLaLanding = () => new Response(null, { status: 302, headers: { location: '/', 'cache-control': 'no-store' } });

export function html(texto, { privada = false, extra = {} } = {}) {
  return new Response(texto, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': privada ? 'private, no-store' : 'public, max-age=0, s-maxage=60',
      ...(privada ? { 'x-robots-tag': 'noindex, nofollow' } : {}),
      vary: 'Cookie',
      ...extra,
    },
  });
}
