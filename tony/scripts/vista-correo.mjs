// Genera la vista previa del correo de confirmación de la lista de espera (no envía nada).
// Uso: node scripts/vista-correo.mjs _docs/vista-correo ../../assets/correo
//   Escribe correo.html, correo-sin-imagenes.html (simula imágenes bloqueadas) y correo.txt.
//   Con base_imagenes (p. ej. "." para revisar en local) sustituye https://tonyaguirre.com.mx/assets/correo/.
import fs from 'node:fs';
import path from 'node:path';

process.env.DROP_AT ||= '2026-12-13T00:00:00-06:00';
process.env.SITIO_URL ||= 'https://tonyaguirre.com.mx';
const { correoSuscripcion } = await import('../api/_lib/plantillas.js');

const [salida = '.', base] = process.argv.slice(2);
const m = correoSuscripcion({ email: 'tu-correo@ejemplo.com' });
const html = base ? m.html.replaceAll('https://tonyaguirre.com.mx/assets/correo/', `${base.replace(/\/$/, '')}/`) : m.html;
fs.mkdirSync(salida, { recursive: true });
fs.writeFileSync(path.join(salida, 'correo.html'), html);
fs.writeFileSync(path.join(salida, 'correo-sin-imagenes.html'), html.replace(/<img ([^>]*?)src="[^"]*"/g, '<img $1src="bloqueada:"'));
fs.writeFileSync(path.join(salida, 'correo.txt'), `Asunto: ${m.asunto}\n\n${m.texto}\n`);
console.log(`Asunto: ${m.asunto}\nHTML: ${(Buffer.byteLength(m.html) / 1024).toFixed(1)} KB`);
