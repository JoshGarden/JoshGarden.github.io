// PayPal Orders v2. Las credenciales viven en el servidor. El comercio se fija
// por ID de vendedor y, en producción, también por el correo de la cuenta elegida.
import { importesValidos } from './tarifa.js';
import { pasarela } from './stripe.js';
import { hmac } from './seguridad.js';
import { facturacionMX } from './facturacion-mx.js';
import { avisoEnvio } from './plazo.js';

const modo = () => process.env.VERCEL_ENV === 'production' ? 'real' : 'prueba';
const vendedor = () => (process.env.TONY_PAYPAL_COMERCIO || '').trim();
const receptor = () => (process.env.TONY_PAYPAL_RECEPTOR || '').trim().toLowerCase();
function receptorValido() {
  return (!receptor() && modo() === 'prueba') ||
    (receptor().length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(receptor()));
}
function esNuestroComercio(payee) {
  if (!receptorValido() || !vendedor() || payee?.merchant_id !== vendedor()) return false;
  // PayPal puede omitir el correo en una consulta. El ID debe coincidir siempre.
  return !receptor() || payee.email_address == null ||
    (typeof payee.email_address === 'string' && payee.email_address.trim().toLowerCase() === receptor());
}
const hostApi = () => modo() === 'real' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
const soloServidor = () => modo() === 'prueba' || process.env.TONY_PAYPAL_FACTURACION === 'servidor-mx';
const formatoID = /^[A-Z0-9]{10,32}$/;
export const firmaPayPal = p => hmac(process.env.PEDIDOS_CLAVE, 'paypal-regreso-mx:' + p.id);

export function pasarelaTienda() {
  const activar = process.env.TONY_PAYPAL_ACTIVO;
  if (!activar || activar === '0') return pasarela();
  const metodo = 'tarjeta';
  const lista = activar === modo() && soloServidor() && receptorValido() && /^[A-Z0-9]{13}$/.test(vendedor()) &&
    Boolean(process.env.TONY_PAYPAL_CLIENT_ID?.trim() && process.env.TONY_PAYPAL_SECRETO?.trim());
  return { proveedor:'paypal', modo:modo(), metodo, disponible:lista,
    motivo:lista ? null : 'paypal_no_configurado' };
}

let acceso;
async function peticion(ruta, opciones) {
  const r = await fetch(hostApi() + ruta, { ...opciones, redirect:'error', signal:AbortSignal.timeout(10000) });
  const datos = await r.json().catch(() => null);
  if (!r.ok || !datos) throw new Error('PayPal HTTP ' + r.status);
  return datos;
}

async function orden(ruta, cuerpo, id) {
  const p = pasarelaTienda();
  if (p.proveedor !== 'paypal' || !p.disponible) throw new Error('PayPal deshabilitado');
  if (!acceso || acceso.hasta < Date.now() || acceso.entorno !== modo()) {
    const basic = Buffer.from(process.env.TONY_PAYPAL_CLIENT_ID + ':' + process.env.TONY_PAYPAL_SECRETO).toString('base64');
    const res = await peticion('/v1/oauth2/token', {method:'POST', body:'grant_type=client_credentials',
      headers:{authorization:'Basic ' + basic,'content-type':'application/x-www-form-urlencoded'}});
    if (!res.access_token) throw new Error('PayPal sin autorización');
    acceso = {token:res.access_token, entorno:modo(), hasta:Date.now() + Math.max(0,(Number(res.expires_in)||0)-60)*1000};
  }
  try {
    return await peticion('/v2/checkout/orders' + ruta, {
      method: cuerpo ? 'POST' : 'GET',
      headers: {authorization:'Bearer ' + acceso.token, 'content-type':'application/json',
        ...(id ? {'PayPal-Request-Id':id, Prefer:'return=representation'} : {})},
      ...(cuerpo ? {body:JSON.stringify(cuerpo)} : {}),
    });
  } catch (e) { acceso = null; throw e; }
}

const mxn = centavos => ({currency_code:'MXN', value:(centavos/100).toFixed(2)});
export function detallePayPal(p, lineas) {
  if (!importesValidos(p,lineas) || p.modo !== modo()) throw new Error('Pedido fuera de tarifa o entorno');
  const d = p.direccion;
  return { intent:'CAPTURE', purchase_units:[{
    reference_id:p.id, custom_id:p.id, invoice_id:p.folio,
    payee:{merchant_id:vendedor(), ...(receptor() ? {email_address:receptor()} : {})},
    description:('Tony Aguirre · ' + p.folio + ' · ' + avisoEnvio(p.modo).split('.')[0]).slice(0,127),
    amount:{...mxn(p.total_centavos), breakdown:{item_total:mxn(p.subtotal_centavos), shipping:mxn(p.envio_centavos)}},
    items:lineas.map(l=>({name:l.producto_nombre + ' · Talla ' + l.talla, sku:l.variante_id,
      unit_amount:mxn(l.precio_unitario_centavos), quantity:String(l.cantidad), category:'PHYSICAL_GOODS'})),
    shipping:{name:{full_name:p.nombre},address:{address_line_1:d.calle,address_line_2:d.colonia,
      admin_area_2:d.ciudad,admin_area_1:d.estado,postal_code:d.cp,country_code:'MX'}}
  }]};
}

export async function crearOrdenPayPal({pedido:p,lineas,facturacion}) {
  const cuerpo = detallePayPal(p,lineas);
  cuerpo.payment_source = {card:{billing_address:facturacionMX(facturacion)}};
  const s = await orden('', cuerpo, 'crear-' + p.id);
  if (!formatoID.test(s.id) || !['CREATED','PAYER_ACTION_REQUIRED'].includes(s.status) || !ordenCorrecta(p,lineas,s)) throw new Error('Orden PayPal inesperada');
  return {id:s.id, url:null};
}

export const consultarPayPal = id => orden('/' + encodeURIComponent(id));
export const capturarPayPal = p => orden('/' + encodeURIComponent(p.pasarela_sesion) + '/capture', {}, 'pagar-' + p.id);

const monto = (dato, esperado) => dato?.currency_code === 'MXN' && typeof dato.value === 'string' &&
  /^\d{1,10}(?:\.\d{1,2})?$/.test(dato.value) && Math.round(Number(dato.value)*100) === esperado;

export function ordenCorrecta(p, lineas, s) {
  if (!importesValidos(p,lineas) || p.modo !== modo() || !s || s.intent !== 'CAPTURE' ||
      !formatoID.test(s.id) || (p.pasarela_sesion && p.pasarela_sesion !== s.id) ||
      s.purchase_units?.length !== 1) return false;
  const u = s.purchase_units[0], b = u?.amount?.breakdown, dir = u?.shipping?.address;
  return Boolean(u && u.reference_id === p.id && u.custom_id === p.id && u.invoice_id === p.folio &&
    esNuestroComercio(u.payee) && dir?.country_code === 'MX' &&
    dir.postal_code === p.direccion.cp && monto(u.amount,p.total_centavos) &&
    monto(b?.item_total,p.subtotal_centavos) && monto(b?.shipping,p.envio_centavos) &&
    Object.entries(b).every(([k,v])=>['item_total','shipping'].includes(k) || monto(v,0)) &&
    u.items?.length === lineas.length && lineas.every(l=>u.items.some(i=>i.sku === l.variante_id &&
      i.quantity === String(l.cantidad) && monto(i.unit_amount, l.precio_unitario_centavos))));
}

// El BIN siempre lo tiene que devolver PayPal. La validación de facturación en
// el comercio se habilita en sandbox y solo con autorización explícita en producción.
// Cualquier indicación de otro país devuelta por PayPal prevalece y bloquea.
export function fuenteMexicana(s,p) {
  const f = s?.payment_source, tarjeta = f?.card;
  if (!tarjeta || Object.keys(f).length !== 1 || tarjeta.bin_details?.bin_country_code !== 'MX') return false;
  if (tarjeta.billing_address != null && tarjeta.billing_address.country_code !== 'MX') return false;
  if (s.payer?.address != null && s.payer.address.country_code !== 'MX') return false;
  if (!tarjeta.billing_address && !(soloServidor() && p?.direccion?.facturacion_pais === 'MX')) return false;
  return !['N','R','U'].includes(tarjeta.authentication_result?.three_d_secure?.authentication_status);
}

export function capturaConfirmada(p,s) {
  const pagos = s?.purchase_units?.[0]?.payments;
  const c = pagos?.captures?.[0];
  return s?.status === 'COMPLETED' && pagos?.captures?.length === 1 && !pagos.refunds?.length &&
    c?.status === 'COMPLETED' && formatoID.test(c.id) && c.final_capture === true && monto(c.amount,p.total_centavos)
    ? c.id : null;
}
