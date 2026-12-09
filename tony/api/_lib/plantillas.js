const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const dinero = (centavos, moneda = 'usd') =>
  new Intl.NumberFormat('es-MX', { style: 'currency', currency: moneda.toUpperCase(), currencyDisplay: 'code' })
    .format(centavos / 100).replace(/ /g, ' ');

const sitio = () => (process.env.SITIO_URL || 'https://tonyaguirre.com.mx').replace(/\/$/, '');

function marco(titulo, cuerpoHtml) {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(titulo)}</title></head>
<body style="margin:0;background:#000;color:#f4ebdd;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#000"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
<tr><td style="padding-bottom:24px;text-align:center"><img src="${sitio()}/assets/logo-tony.webp" width="180" alt="Tony Aguirre" style="display:inline-block;width:180px;height:auto"></td></tr>
<tr><td style="border:2px solid #e3141b;padding:28px 24px;background:#0b0000">${cuerpoHtml}</td></tr>
<tr><td style="padding-top:18px;font-size:12px;color:#8a8079;text-align:center">Tony Aguirre · ${esc(sitio().replace(/^https?:\/\//, ''))}</td></tr>
</table></td></tr></table></body></html>`;
}

export function correoSuscripcion(fila) {
  const asunto = 'Ya estás en la lista de espera de Tony Aguirre';
  const html = marco(asunto, `
    <h1 style="margin:0 0 14px;font-size:24px;color:#fff;text-transform:uppercase;letter-spacing:.04em">Estás dentro</h1>
    <p style="margin:0 0 12px;font-size:16px;line-height:1.5">Registramos <strong>${esc(fila.email)}</strong> en la lista de espera.</p>
    <p style="margin:0;font-size:16px;line-height:1.5">Te escribiremos a este correo cuando haya novedades del lanzamiento.</p>`);
  const texto = `Registramos ${fila.email} en la lista de espera de Tony Aguirre.\nTe escribiremos a este correo cuando haya novedades del lanzamiento.\n\n${sitio()}`;
  return { para: fila.email, asunto, html, texto };
}

export function correoPedidoPagado(pedido, lineas) {
  const asunto = `Pago recibido · pedido ${pedido.folio}`;
  const filas = lineas.map(l => `<tr>
      <td style="padding:6px 0;font-size:15px">${esc(l.producto_nombre)} · Talla ${esc(l.talla)} × ${l.cantidad}</td>
      <td style="padding:6px 0;font-size:15px;text-align:right;white-space:nowrap">${esc(dinero(l.importe_centavos, pedido.moneda))}</td></tr>`).join('');
  const prueba = pedido.modo === 'prueba'
    ? '<p style="margin:0 0 14px;padding:8px 10px;border:1px dashed #f4ebdd;font-size:13px">MODO PRUEBA: no se realizó ningún cobro real.</p>' : '';
  const html = marco(asunto, `${prueba}
    <h1 style="margin:0 0 14px;font-size:24px;color:#fff;text-transform:uppercase;letter-spacing:.04em">Pago recibido</h1>
    <p style="margin:0 0 16px;font-size:16px;line-height:1.5">Gracias, ${esc(pedido.nombre)}. Tu pedido <strong>${esc(pedido.folio)}</strong> quedó pagado.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="color:#f4ebdd">${filas}
      <tr><td style="padding:10px 0 4px;border-top:1px solid #5a1010;font-size:15px">Envío</td><td style="padding:10px 0 4px;border-top:1px solid #5a1010;text-align:right;font-size:15px">${esc(dinero(pedido.envio_centavos, pedido.moneda))}</td></tr>
      <tr><td style="padding:4px 0;font-size:17px;font-weight:bold">Total</td><td style="padding:4px 0;text-align:right;font-size:17px;font-weight:bold">${esc(dinero(pedido.total_centavos, pedido.moneda))}</td></tr>
    </table>
    <p style="margin:16px 0 0;font-size:14px;line-height:1.5">Te avisaremos por correo cuando tu pedido salga a envío.</p>`);
  const texto = `${pedido.modo === 'prueba' ? 'MODO PRUEBA: no se realizó ningún cobro real.\n\n' : ''}Gracias, ${pedido.nombre}. Tu pedido ${pedido.folio} quedó pagado.\n\n`
    + lineas.map(l => `${l.producto_nombre} · Talla ${l.talla} × ${l.cantidad}: ${dinero(l.importe_centavos, pedido.moneda)}`).join('\n')
    + `\nEnvío: ${dinero(pedido.envio_centavos, pedido.moneda)}\nTotal: ${dinero(pedido.total_centavos, pedido.moneda)}\n`;
  return { para: pedido.email, asunto, html, texto };
}
