// Genera la vista previa de los correos (no envía nada): lista de espera y confirmación de pago con datos de ejemplo.
// Uso: node scripts/vista-correo.mjs _docs/vista-correo ../../assets/correo
//   Escribe correo.html, correo-sin-imagenes.html (simula imágenes bloqueadas), correo.txt,
//   correo-pedido.html y correo-pedido.txt (el enlace del ejemplo usa una clave ficticia: no abre ningún pedido real).
//   Con base_imagenes (p. ej. "." para revisar en local) sustituye https://tonyaguirre.com.mx/assets/correo/.
import fs from 'node:fs';
import path from 'node:path';

process.env.SITIO_URL ||= 'https://tonyaguirre.com.mx';
process.env.PEDIDOS_CLAVE = 'clave-ficticia-solo-para-la-vista-previa-del-correo';
const { correoSuscripcion, correoPedidoPagado } = await import('../api/_lib/plantillas.js');

const [salida = '.', base] = process.argv.slice(2);
const m = correoSuscripcion({ email: 'tu-correo@ejemplo.com' });
const html = base ? m.html.replaceAll('https://tonyaguirre.com.mx/assets/correo/', `${base.replace(/\/$/, '')}/`) : m.html;
fs.mkdirSync(salida, { recursive: true });
fs.writeFileSync(path.join(salida, 'correo.html'), html);
fs.writeFileSync(path.join(salida, 'correo-sin-imagenes.html'), html.replace(/<img ([^>]*?)src="[^"]*"/g, '<img $1src="bloqueada:"'));
fs.writeFileSync(path.join(salida, 'correo.txt'), `Asunto: ${m.asunto}\n\n${m.texto}\n`);
console.log(`Asunto: ${m.asunto}\nHTML: ${(Buffer.byteLength(m.html) / 1024).toFixed(1)} KB`);

const pedido = {
  id: '00000000-0000-4000-8000-000000000000', folio: 'TA-EJEMPL', modo: 'prueba', moneda: 'mxn', nombre: 'Nombre Apellido', email: 'tu-correo@ejemplo.com',
  direccion: { calle: 'Calle Ejemplo 123', colonia: 'Centro', ciudad: 'Ciudad de México', estado: 'CDMX', cp: '06000', pais: 'MX' },
  subtotal_centavos: 209700, envio_centavos: 10000, total_centavos: 219700, pagado_en: '2026-12-19T01:12:00Z',
};
const lineas = [
  { producto_nombre: 'Playera Tony', talla: 'M', cantidad: 2, precio_unitario_centavos: 69900, importe_centavos: 139800 },
  { producto_nombre: 'Playera Tazos', talla: 'XL', cantidad: 1, precio_unitario_centavos: 69900, importe_centavos: 69900 },
];
const mp = correoPedidoPagado(pedido, lineas);
fs.writeFileSync(path.join(salida, 'correo-pedido.html'), base ? mp.html.replaceAll('https://tonyaguirre.com.mx/assets/correo/', `${base.replace(/\/$/, '')}/`) : mp.html);
fs.writeFileSync(path.join(salida, 'correo-pedido.txt'), `Asunto: ${mp.asunto}\n\n${mp.texto}\n`);
console.log(`Asunto: ${mp.asunto}\nHTML: ${(Buffer.byteLength(mp.html) / 1024).toFixed(1)} KB`);
