import { readFile } from 'node:fs/promises';
import path from 'node:path';

const cache = new Map();

export async function leerPagina(relativa) {
  if (!cache.has(relativa)) cache.set(relativa, await readFile(path.join(process.cwd(), relativa), 'utf8'));
  return cache.get(relativa);
}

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
