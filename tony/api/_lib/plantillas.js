import { fechaDrop } from './seguridad.js';
import { enlacePedido } from './tienda.js';
import { avisoEnvio } from './plazo.js';

/*
 * Plantillas de correo. HTML pensado para Gmail, Outlook (escritorio y web) y Apple Mail:
 * tablas, estilos en línea, ancho fluido con tope de 600 px (tabla fantasma para Outlook),
 * imágenes JPG con URL HTTPS absoluta y ancho/alto declarados, texto alternativo, preheader
 * y versión de texto plano. Todo lo esencial (titular, fecha, botón) es texto real, así que
 * el correo se entiende aunque el cliente bloquee las imágenes.
 */

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const dinero = (centavos, moneda = 'mxn') =>
  moneda.toLowerCase() === 'mxn' ? '$' + (centavos / 100).toLocaleString('es-MX') + ' MXN' :
  new Intl.NumberFormat('es-MX', { style: 'currency', currency: moneda.toUpperCase(), currencyDisplay: 'code' })
    .format(centavos / 100).replace(/ /g, ' ');

const sitio = () => (process.env.SITIO_URL || 'https://tonyaguirre.com.mx').replace(/\/$/, '');
/** Las imágenes del correo siempre salen del dominio público por HTTPS (nunca de localhost). */
const imagenes = () => {
  const s = sitio();
  return /^https:\/\//.test(s) && !/localhost|127\.0\.0\.1/.test(s) ? s : 'https://tonyaguirre.com.mx';
};
const dominio = () => sitio().replace(/^https?:\/\//, '');
const SITIO_OFICIAL_CORREO = 'https://tonyaguirre.com.mx';

const C = { rojo: '#e3141b', crema: '#f4ebdd', blanco: '#ffffff', gris: '#9b918a', fondo: '#000000', caja: '#0d0101', borde: '#5a1010' };
const TITULAR = `'Oswald','Arial Narrow','Helvetica Neue',Arial,sans-serif`;
const TEXTO = `'Archivo Narrow','Arial Narrow','Helvetica Neue',Arial,sans-serif`;

/** Partes de la fecha del drop en hora de la Ciudad de México (o null si la fecha ya pasó o no es válida). */
export function partesDrop(ahora = Date.now()) {
  const iso = fechaDrop();
  if (!iso || Date.parse(iso) <= ahora) return null;
  const timeZone = 'America/Mexico_City';
  const f = new Intl.DateTimeFormat('es-MX', { timeZone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    .formatToParts(new Date(iso));
  const p = Object.fromEntries(f.map(x => [x.type, x.value]));
  // «7:00 PM»: Intl separa con un espacio estrecho que algunos clientes de correo no pintan.
  const hora = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(iso)).replace(/\s/g, ' ');
  return {
    diaSemana: p.weekday, dia: p.day, mes: p.month, anio: p.year, hora,
    largo: `${p.weekday} ${p.day} de ${p.month} de ${p.year}, ${hora} (hora de la Ciudad de México)`,
  };
}

/** Texto oculto que los clientes muestran junto al asunto; el relleno evita que se cuele el resto del cuerpo. */
const preheader = t => `<div style="display:none;font-size:1px;color:#000000;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">${esc(t)}${'&#847;&zwnj;&nbsp;'.repeat(60)}</div>`;

function documento(titulo, pre, cuerpo) {
  return `<!DOCTYPE html>
<html lang="es" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no, date=no, address=no, email=no">
<meta name="color-scheme" content="dark">
<meta name="supported-color-schemes" content="dark">
<title>${esc(titulo)}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript>
<style>td,th,div,p,a,h1,span{font-family:Arial,Helvetica,sans-serif !important}</style><![endif]-->
<!--[if !mso]><!--><link href="https://fonts.googleapis.com/css2?family=Archivo+Narrow:wght@500;600;700&family=Oswald:wght@600;700&display=swap" rel="stylesheet"><!--<![endif]-->
<style>
  :root{color-scheme:dark;supported-color-schemes:dark}
  body{margin:0!important;padding:0!important;width:100%!important;background:#000000}
  a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important}
  @media (max-width:620px){
    .pad{padding-left:22px!important;padding-right:22px!important}
    .h1{font-size:40px!important;line-height:42px!important}
    .fecha-dia{font-size:44px!important;line-height:46px!important}
    .boton a{display:block!important}
  }
</style>
</head>
<body style="margin:0;padding:0;background:#000000;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%">
${preheader(pre)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#000000" style="background:#000000">
<tr><td align="center" style="padding:0">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" align="center"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;margin:0 auto">
${cuerpo}
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>`;
}

/** Botón «a prueba de balas»: fondo en la celda (todos los clientes) + VML para Outlook escritorio. */
function boton(texto, url) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" class="boton" style="margin:0 auto"><tr><td align="center" bgcolor="${C.rojo}" style="background:${C.rojo};border:2px solid ${C.rojo}">
<!--[if mso]><v:rect xmlns:v="urn:schemas-microsoft-com:vml" href="${esc(url)}" style="height:52px;v-text-anchor:middle;width:320px;" stroke="f" fillcolor="${C.rojo}"><center style="color:#ffffff;font-family:Arial,sans-serif;font-size:16px;font-weight:bold;letter-spacing:2px">${esc(texto)}</center></v:rect><![endif]-->
<!--[if !mso]><!--><a href="${esc(url)}" target="_blank" style="display:inline-block;padding:17px 34px;font-family:${TITULAR};font-size:17px;line-height:18px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#ffffff;text-decoration:none">${esc(texto)}</a><!--<![endif]-->
</td></tr></table>`;
}

function pie(email) {
  return `<tr><td class="pad" align="center" style="padding:26px 40px 40px;font-family:${TEXTO};font-size:13px;line-height:20px;color:${C.gris}">
Recibiste este correo porque registraste <span style="color:${C.crema}">${esc(email)}</span> en la lista de espera de
<a href="${esc(sitio())}" style="color:${C.crema};text-decoration:underline">${esc(dominio())}</a>.
Si no fuiste tú, responde a este correo y te quitamos de la lista.<br><br>
<span style="font-family:${TITULAR};letter-spacing:.2em;text-transform:uppercase;color:${C.rojo}">Tony Aguirre</span>
</td></tr>`;
}

/** Confirmación de alta en la lista de espera. Solo usa el correo registrado: el formulario no pide más datos. */
export function correoSuscripcion(fila, ahora = Date.now()) {
  const d = partesDrop(ahora);
  const accion = d ? 'Ver la cuenta regresiva' : 'Visitar el sitio';
  const img = imagenes();
  const asunto = 'Ya estás en la lista · Tony Aguirre';
  const pre = d
    ? `Registramos tu correo. El próximo drop llega el ${d.diaSemana} ${d.dia} de ${d.mes} a las ${d.hora}, hora CDMX.`
    : 'Registramos tu correo en la lista de espera de Tony Aguirre.';

  const bloqueFecha = d ? `
<tr><td class="pad" style="padding:6px 40px 30px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.caja}" style="background:${C.caja};border:2px solid ${C.rojo}">
    <tr><td align="center" style="padding:22px 18px 8px;font-family:${TITULAR};font-size:13px;line-height:16px;font-weight:600;letter-spacing:.32em;text-transform:uppercase;color:${C.crema}">Próximo drop</td></tr>
    <tr><td align="center" class="fecha-dia" style="padding:0 18px;font-family:${TITULAR};font-size:54px;line-height:58px;font-weight:700;text-transform:uppercase;color:${C.rojo}">${esc(d.dia)} ${esc(d.mes.slice(0, 3))}</td></tr>
    <tr><td align="center" style="padding:6px 18px 4px;font-family:${TITULAR};font-size:18px;line-height:24px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:${C.blanco}">${esc(d.diaSemana)} · ${esc(d.hora)}</td></tr>
    <tr><td align="center" style="padding:0 18px 22px;font-family:${TEXTO};font-size:13px;line-height:18px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:${C.crema}">Hora de la Ciudad de México · ${esc(d.anio)}</td></tr>
  </table>
</td></tr>` : '';

  const html = documento(asunto, pre, `
<tr><td align="center" bgcolor="#000000" style="background:#000000;padding:0;font-size:0;line-height:0">
  <a href="${esc(sitio())}" target="_blank" style="text-decoration:none"><img src="${img}/assets/correo/hero.jpg" width="600" alt="TONY AGUIRRE" style="display:block;width:100%;max-width:600px;height:auto;border:0;outline:none;text-decoration:none;font-family:${TITULAR};font-size:40px;line-height:48px;font-weight:700;letter-spacing:.06em;color:${C.rojo};text-align:center;background:#000000"></a>
</td></tr>
<tr><td class="pad" align="center" style="padding:8px 40px 0;font-family:${TITULAR};font-size:13px;line-height:16px;font-weight:600;letter-spacing:.32em;text-transform:uppercase;color:${C.crema}">Lista de espera</td></tr>
<tr><td class="pad" align="center" style="padding:12px 40px 0">
  <h1 class="h1" style="margin:0;font-family:${TITULAR};font-size:48px;line-height:50px;font-weight:700;letter-spacing:.02em;text-transform:uppercase;color:${C.blanco}">Ya estás <span style="color:${C.rojo};white-space:nowrap">en la lista</span></h1>
</td></tr>
<tr><td class="pad" align="center" style="padding:18px 40px 26px;font-family:${TEXTO};font-size:17px;line-height:26px;font-weight:500;color:${C.crema}">
  Registramos <strong style="color:${C.blanco};font-weight:700">${esc(fila.email)}</strong>.<br>
  Te escribiremos a este correo con las novedades del lanzamiento.
</td></tr>
${bloqueFecha}
<tr><td class="pad" align="center" style="padding:0 40px 34px">${boton(accion, sitio())}</td></tr>
<tr><td align="center" style="padding:0;font-size:0;line-height:0">
  <img src="${img}/assets/correo/tazos.jpg" width="600" alt="" style="display:block;width:100%;max-width:600px;height:auto;border:0;outline:none">
</td></tr>
<tr><td style="padding:0 40px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td height="1" style="height:1px;font-size:0;line-height:0;background:${C.borde}">&nbsp;</td></tr></table></td></tr>
${pie(fila.email)}`);

  const texto = [
    'TONY AGUIRRE · LISTA DE ESPERA',
    '',
    'YA ESTÁS EN LA LISTA',
    '',
    `Registramos ${fila.email}.`,
    'Te escribiremos a este correo con las novedades del lanzamiento.',
    ...(d ? ['', `Próximo drop: ${d.largo}.`] : []),
    '',
    `${accion}: ${sitio()}`,
    '',
    '—',
    `Recibiste este correo porque registraste ${fila.email} en la lista de espera de ${dominio()}.`,
    'Si no fuiste tú, responde a este correo y te quitamos de la lista.',
  ].join('\n');

  return { para: fila.email, asunto, html, texto };
}

const nombrePais = c => { try { return new Intl.DisplayNames(['es'], { type: 'region' }).of(c) || c; } catch { return c; } };
const fechaCdmx = d => new Intl.DateTimeFormat('es-MX', { timeZone: 'America/Mexico_City', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(d)).replace(/\s/g, ' ');

/**
 * Confirmación de pago. Solo se construye para pedidos que la pasarela confirmó y que cuadraron (webhook o cron con el mismo
 * reclamo e idempotencia). El enlace al estado se vuelve a firmar en cada intento: nunca se guarda el token en claro.
 * No promete avisos de envío: el estado de preparación y la guía se consultan en el enlace cuando se registran.
 */
export function correoPedidoPagado(pedido, lineas) {
  const enlace = enlacePedido(pedido);
  const proveedor = pedido.pasarela === 'paypal' ? 'PayPal' : 'Stripe';
  const m = c => dinero(c, pedido.moneda);
  const simulado = pedido.modo === 'prueba';
  const plazo = avisoEnvio(pedido.modo);
  const asunto = `${simulado ? '[Prueba sin cobro] ' : ''}Pago recibido · pedido ${pedido.folio}`;
  const d = pedido.direccion || {};
  const destino = [d.calle, d.colonia, [d.cp, d.ciudad].filter(Boolean).join(' '), d.estado, nombrePais(d.pais)].filter(Boolean);
  const piezas = lineas.reduce((n, l) => n + l.cantidad, 0);
  const pagado = pedido.pagado_en ? fechaCdmx(pedido.pagado_en) : null;
  const celda = (contenido, extra = '') => `<td style="padding:10px 0;border-bottom:1px solid ${C.borde};font-family:${TEXTO};font-size:15px;line-height:21px;color:${C.crema};${extra}">${contenido}</td>`;
  const filas = lineas.map(l => `<tr>
      ${celda(`<strong style="color:${C.blanco};font-weight:700">${esc(l.producto_nombre)}</strong><br><span style="font-size:13px;color:${C.gris}">Talla ${esc(l.talla)} · ${l.cantidad} × ${esc(m(l.precio_unitario_centavos))}</span>`)}
      ${celda(esc(m(l.importe_centavos)), 'text-align:right;white-space:nowrap;vertical-align:top')}</tr>`).join('');
  const suma = (etiqueta, valor, fuerte) => `<tr><td style="padding:${fuerte ? '10px 0 0' : '8px 0 0'};font-family:${fuerte ? TITULAR : TEXTO};font-size:${fuerte ? '19px' : '15px'};font-weight:${fuerte ? 700 : 500};letter-spacing:${fuerte ? '.06em' : '0'};text-transform:${fuerte ? 'uppercase' : 'none'};color:${fuerte ? C.blanco : C.crema}">${etiqueta}</td>
    <td style="padding:${fuerte ? '10px 0 0' : '8px 0 0'};text-align:right;white-space:nowrap;font-family:${fuerte ? TITULAR : TEXTO};font-size:${fuerte ? '19px' : '15px'};font-weight:${fuerte ? 700 : 500};color:${fuerte ? C.rojo : C.crema}">${esc(valor)}</td></tr>`;
  const prueba = simulado
    ? `<tr><td class="pad" style="padding:0 40px 18px"><p style="margin:0;padding:10px 12px;border:1px dashed ${C.crema};font-family:${TEXTO};font-size:13px;line-height:18px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${C.crema};text-align:center">Modo prueba · no se realizó ningún cobro real</p></td></tr>` : '';

  const html = documento(asunto, `${simulado ? 'Simulación sin cobro ni envío.' : proveedor + ' confirmó tu pago.'} Pedido ${pedido.folio}: ${piezas} ${piezas === 1 ? 'pieza' : 'piezas'}, total ${m(pedido.total_centavos)}.`, `
<tr><td align="center" style="padding:30px 20px 6px"><a href="${esc(SITIO_OFICIAL_CORREO)}" target="_blank" style="text-decoration:none"><img src="${imagenes()}/assets/correo/logo.jpg" width="240" alt="TONY AGUIRRE" style="display:block;width:240px;max-width:60%;height:auto;border:0;font-family:${TITULAR};font-size:30px;line-height:36px;font-weight:700;letter-spacing:.06em;color:${C.rojo}"></a></td></tr>
<tr><td class="pad" align="center" style="padding:14px 40px 0;font-family:${TITULAR};font-size:13px;line-height:16px;font-weight:600;letter-spacing:.32em;text-transform:uppercase;color:${C.crema}">Pedido ${esc(pedido.folio)}</td></tr>
<tr><td class="pad" align="center" style="padding:12px 40px 0"><h1 class="h1" style="margin:0;font-family:${TITULAR};font-size:46px;line-height:48px;font-weight:700;letter-spacing:.02em;text-transform:uppercase;color:${C.blanco}">Pago <span style="color:${C.rojo}">recibido</span></h1></td></tr>
<tr><td class="pad" align="center" style="padding:16px 40px 24px;font-family:${TEXTO};font-size:17px;line-height:26px;font-weight:500;color:${C.crema}">
  Gracias, ${esc(pedido.nombre)}. ${proveedor} confirmó tu pago${pagado ? ` el ${esc(pagado)} (hora CDMX)` : ''}.
</td></tr>
${prueba}
<tr><td class="pad" style="padding:0 40px 26px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.caja}" style="background:${C.caja};border:2px solid ${C.rojo}"><tr><td style="padding:18px 22px 22px">
    <p style="margin:0 0 4px;font-family:${TITULAR};font-size:13px;line-height:16px;font-weight:600;letter-spacing:.28em;text-transform:uppercase;color:${C.crema}">Tu pedido</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${filas}
      ${suma('Subtotal', m(pedido.subtotal_centavos))}
      ${suma(pedido.moneda === 'mxn' ? 'Envío obligatorio' : 'Envío', m(pedido.envio_centavos))}
      ${suma('Total', m(pedido.total_centavos), true)}
    </table>
    <p style="margin:16px 0 0;padding-top:12px;border-top:1px solid ${C.borde};font-family:${TEXTO};font-size:15px;line-height:22px;color:${C.crema}"><strong style="color:${C.blanco}">¿Cuándo se envía?</strong><br>${esc(plazo)}</p>
  </td></tr></table>
</td></tr>
<tr><td class="pad" style="padding:0 40px 26px;font-family:${TEXTO};font-size:15px;line-height:22px;color:${C.crema}">
  <span style="font-family:${TITULAR};font-size:13px;letter-spacing:.28em;text-transform:uppercase;color:${C.crema}">Envío a</span><br>
  <strong style="color:${C.blanco}">${esc(pedido.nombre)}</strong><br>${destino.map(esc).join('<br>')}
</td></tr>
<tr><td class="pad" align="center" style="padding:0 40px 16px">${boton('Ver estado de mi pedido', enlace)}</td></tr>
<tr><td class="pad" align="center" style="padding:0 40px 8px;font-family:${TEXTO};font-size:13px;line-height:19px;color:${C.gris}">Si el botón no abre, copia este enlace en tu navegador:</td></tr>
<tr><td class="pad" align="center" style="padding:0 40px 18px;font-family:${TEXTO};font-size:13px;line-height:19px;word-break:break-all"><a href="${esc(enlace)}" target="_blank" style="color:${C.crema};text-decoration:underline">${esc(enlace)}</a></td></tr>
<tr><td class="pad" align="center" style="padding:0 40px 30px;font-family:${TEXTO};font-size:15px;line-height:22px;color:${C.crema}">
  Ahí ves el estado de tu pago y, cuando los registremos, la preparación y la guía de envío. El enlace es personal: no lo compartas.<br>¿Dudas? Responde a este correo.
</td></tr>
<tr><td align="center" style="padding:0;font-size:0;line-height:0"><img src="${imagenes()}/assets/correo/tazos.jpg" width="600" alt="" style="display:block;width:100%;max-width:600px;height:auto;border:0;outline:none"></td></tr>
<tr><td class="pad" align="center" style="padding:22px 40px 40px;font-family:${TEXTO};font-size:13px;line-height:20px;color:${C.gris}">
  Recibiste este correo porque hiciste el pedido ${esc(pedido.folio)} en <a href="${esc(SITIO_OFICIAL_CORREO)}" style="color:${C.crema};text-decoration:underline">tonyaguirre.com.mx</a>.<br><br>
  <span style="font-family:${TITULAR};letter-spacing:.2em;text-transform:uppercase;color:${C.rojo}">Tony Aguirre</span>
</td></tr>`);

  const texto = [
    `TONY AGUIRRE · PEDIDO ${pedido.folio}`, '',
    'PAGO RECIBIDO', '',
    ...(pedido.modo === 'prueba' ? ['MODO PRUEBA: no se realizó ningún cobro real.', ''] : []),
    `Gracias, ${pedido.nombre}. ${proveedor} confirmó tu pago${pagado ? ` el ${pagado} (hora CDMX)` : ''}.`, '',
    ...lineas.map(l => `- ${l.producto_nombre} · Talla ${l.talla} · ${l.cantidad} × ${m(l.precio_unitario_centavos)} = ${m(l.importe_centavos)}`),
    '', `Subtotal: ${m(pedido.subtotal_centavos)}`, `Envío${pedido.moneda === 'mxn' ? ' obligatorio' : ''}: ${m(pedido.envio_centavos)}`, `Total: ${m(pedido.total_centavos)}`, '',
    '¿Cuándo se envía?', plazo, '',
    'Envío a:', pedido.nombre, ...destino, '',
    `Ver estado de mi pedido: ${enlace}`,
    'Ahí ves el estado de tu pago y, cuando los registremos, la preparación y la guía de envío. El enlace es personal: no lo compartas.',
    '¿Dudas? Responde a este correo.', '', '—',
    `Recibiste este correo porque hiciste el pedido ${pedido.folio} en tonyaguirre.com.mx.`,
  ].join('\n');
  return { para: pedido.email, asunto, html, texto };
}
