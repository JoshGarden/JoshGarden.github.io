// Servidor de desarrollo que imita vercel.json (rutas, 404 privados, funciones con firma Web).
// Uso: DATABASE_URL=… PORT=5310 node scripts/servidor-local.mjs
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(RAIZ);
const conf = JSON.parse(await readFile(path.join(RAIZ, 'vercel.json'), 'utf8'));
const TIPOS = { '.svg': 'image/svg+xml', '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json' };

async function funcion(ruta, req, url) {
  const archivo = path.join(RAIZ, ruta.replace(/^\//, '') + '.js');
  const mod = await import(pathToFileURL(archivo).href);
  const metodo = mod[req.method];
  if (!metodo) return new Response('Method Not Allowed', { status: 405 });
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
  // Como en Vercel: x-real-ip es la IP del cliente (las pruebas la simulan con x-forwarded-for).
  headers.set('x-real-ip', (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '127.0.0.1');
  const cuerpo = ['GET', 'HEAD'].includes(req.method) ? undefined : Readable.toWeb(req);
  return metodo(new Request(url, { method: req.method, headers, body: cuerpo, duplex: 'half' }));
}

const servidor = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const extra = {};
    let respuesta = null;
    for (const r of conf.routes) {
      if (r.handle) break;
      if (!new RegExp(`^${r.src}$`).test(url.pathname)) continue;
      // Como Vercel: los encabezados de rutas posteriores reemplazan a los anteriores (sin distinguir mayúsculas).
      if (r.headers) for (const [k, v] of Object.entries(r.headers)) extra[k.toLowerCase()] = v;
      if (r.continue) continue;
      if (r.status && !r.dest) { respuesta = new Response('Not Found', { status: r.status }); break; }
      if (r.dest) { respuesta = await funcion(r.dest, req, url); break; }
    }
    if (!respuesta && url.pathname.startsWith('/api/')) {
      const ruta = url.pathname.replace(/\/$/, '');
      try { await stat(path.join(RAIZ, ruta + '.js')); respuesta = await funcion(ruta, req, url); }
      catch (e) { if (e.code === 'ENOENT') respuesta = new Response('Not Found', { status: 404 }); else throw e; }
    }
    if (!respuesta) {
      let archivo = path.join(RAIZ, decodeURIComponent(url.pathname));
      if (!archivo.startsWith(RAIZ)) archivo = RAIZ + '/no-existe';
      try { if ((await stat(archivo)).isDirectory()) archivo = path.join(archivo, 'index.html'); } catch { /* 404 abajo */ }
      try {
        respuesta = new Response(await readFile(archivo), { headers: { 'content-type': TIPOS[path.extname(archivo)] || 'application/octet-stream' } });
      } catch { respuesta = new Response('Not Found', { status: 404 }); }
    }
    const cab = { ...extra };
    respuesta.headers.forEach((v, k) => { if (k !== 'set-cookie') cab[k] = v; });
    const cookies = respuesta.headers.getSetCookie();
    if (cookies.length) cab['set-cookie'] = cookies;
    res.writeHead(respuesta.status, cab);
    res.end(Buffer.from(await respuesta.arrayBuffer()));
  } catch (e) {
    console.error(e);
    res.writeHead(500); res.end('error local');
  }
});

const PUERTO = Number(process.env.PORT || 5310);
servidor.listen(PUERTO, () => console.log(`Tony local en http://localhost:${PUERTO}`));
