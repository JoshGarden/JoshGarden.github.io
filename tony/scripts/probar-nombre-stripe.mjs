// Se ejecuta exclusivamente en Preview con una clave de pruebas. No escribe pedidos ni cobra.
import { randomUUID } from 'node:crypto';
import { crearSesionCheckout, consultarSesion, pasarela } from '../api/_lib/stripe.js';
const pz = pasarela();
if(process.env.VERCEL_ENV!=='preview'||pz.modo!=='prueba'||!pz.disponible||!/^(sk|rk)_test_/.test(pz.clave)||process.env.STRIPE_API_BASE) {
  console.error('TONY_QA sin Stripe de pruebas'); process.exit(1);
}
process.env.PEDIDOS_CLAVE = randomUUID();
const pedido={id:randomUUID(),folio:'TA-PRUEBA',nombre:'Prueba local',modo:'prueba',direccion:{pais:'MX',calle:'Prueba 10',colonia:'Centro',ciudad:'Cuauhtemoc',estado:'Ciudad de Mexico',cp:'06000'},moneda:'mxn',subtotal_centavos:69900,envio_centavos:10000,total_centavos:79900,reserva_expira:new Date(Date.now()+2100000).toISOString()};
const lineas=[{variante_id:'playera-tony-m',producto_nombre:'Playera Tony',talla:'M',cantidad:1,precio_unitario_centavos:69900,importe_centavos:69900}];
let sesion;
try {
  sesion=await crearSesionCheckout({pedido,lineas,base:'https://tonyaguirre.com.mx'});
  const s=await consultarSesion(sesion.id,true);
  const result={test:s.livemode===false,nombre:s.branding_settings?.display_name==='Tony Aguirre',facturacion:s.billing_address_collection==='required',producto:s.amount_subtotal===69900,envio:s.total_details?.amount_shipping===10000,total:s.amount_total===79900&&s.currency==='mxn',soloTarjeta:s.payment_method_types?.length===1&&s.payment_method_types[0]==='card',sinPago:s.payment_status==='unpaid'&&!s.payment_intent};
  console.log('TONY_QA '+JSON.stringify(result));
  if(!Object.values(result).every(Boolean))process.exitCode=1;
} catch(e) {
  console.error('TONY_QA fallo '+(/^stripe \d{3} [a-z_]*$/i.test(e.message)?e.message:'revisar sesion'));process.exitCode=1;
} finally {
  if(/^cs_test_[A-Za-z0-9]+$/.test(sesion?.id||'')&&sesion.livemode===false) {
    const r=await fetch('https://api.stripe.com/v1/checkout/sessions/'+sesion.id+'/expire',{method:'POST',headers:{authorization:'Bearer '+pz.clave,'stripe-version':'2026-11-18.endive'},redirect:'error'});
    const d=await r.json(); console.log('TONY_QA expirada='+(r.ok&&d.status==='expired'&&d.payment_status==='unpaid'));
  }
}
