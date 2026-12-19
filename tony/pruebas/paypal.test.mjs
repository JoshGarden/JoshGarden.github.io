import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capturaConfirmada, detallePayPal, fuenteMexicana, ordenCorrecta, pasarelaTienda } from '../api/_lib/paypal.js';
import { faltantesCompra } from '../api/_lib/tienda.js';

const p = {id:'pedido-ficticio',folio:'TA-ABC123',direccion:{pais:'MX',cp:'06000'},modo:'prueba',
  subtotal_centavos:69900,envio_centavos:10000,total_centavos:79900,moneda:'mxn',pasarela_sesion:'PAYPALTEST1234567'};
const linea = {variante_id:'playera-tony-m',producto_nombre:'Playera Tony',cantidad:1,talla:'M',precio_unitario_centavos:69900,importe_centavos:69900};
const config = {VERCEL_ENV:'preview',TONY_PAYPAL_ACTIVO:'prueba',TONY_PAYPAL_COMERCIO:'TESTPAYPAL123',
  TONY_PAYPAL_CLIENT_ID:'solo-local',TONY_PAYPAL_SECRETO:'solo-local'};
function preparar(t) {
  const anterior = {...process.env};
  t.after(()=>{process.env=anterior;});
  Object.assign(process.env,config);
  delete process.env.TONY_PAYPAL_RECEPTOR;
}

test('en producción PayPal recibe el correo y el ID del comercio elegidos por el servidor',t=>{
  preparar(t);
  Object.assign(process.env,{VERCEL_ENV:'production',TONY_PAYPAL_ACTIVO:'real',TONY_PAYPAL_FACTURACION:'servidor-mx'});
  assert.equal(pasarelaTienda().disponible,false);
  process.env.TONY_PAYPAL_RECEPTOR='faltan-datos';
  assert.equal(pasarelaTienda().disponible,false);
  process.env.TONY_PAYPAL_RECEPTOR='  TIENDA@example.invalid ';
  assert.equal(pasarelaTienda().disponible,true);
  const pedido={...p,modo:'real',payee:{email_address:'otro@example.invalid'}};
  const s={...detallePayPal(pedido,[linea]),id:p.pasarela_sesion};
  const destinatario=s.purchase_units[0].payee;
  assert.deepEqual(destinatario,{merchant_id:config.TONY_PAYPAL_COMERCIO,email_address:'tienda@example.invalid'});
  assert.equal(ordenCorrecta(pedido,[linea],s),true);
  assert.equal(JSON.stringify(pasarelaTienda()).includes('tienda@example.invalid'),false);
  destinatario.email_address='otro@example.invalid';
  assert.equal(ordenCorrecta(pedido,[linea],s),false);
  delete destinatario.email_address;
  assert.equal(ordenCorrecta(pedido,[linea],s),true);
  destinatario.merchant_id='OTROVENDEDOR1';
  assert.equal(ordenCorrecta(pedido,[linea],s),false);
  destinatario.email_address='tienda@example.invalid';
  assert.equal(ordenCorrecta(pedido,[linea],s),false);
});

test('PayPal nunca activa el sandbox en producción ni cobra en preview',t=>{
  preparar(t);
  assert.equal(pasarelaTienda().disponible,true);
  assert.ok(faltantesCompra({publico:true,pasarela:pasarelaTienda()}).includes('PayPal de prueba'));
  process.env.TONY_PAYPAL_ACTIVO='real';
  assert.equal(pasarelaTienda().disponible,false);
  process.env.VERCEL_ENV='production';
  process.env.TONY_PAYPAL_ACTIVO='prueba';
  assert.equal(pasarelaTienda().disponible,false);
  process.env.TONY_PAYPAL_ACTIVO='real';
  delete process.env.TONY_PAYPAL_COMERCIO;
  assert.equal(pasarelaTienda().disponible,false);
});

test('PayPal valida el destinatario, la talla, el envío obligatorio y los importes en MXN',t=>{
  preparar(t);
  const s = {...detallePayPal(p,[linea]),id:p.pasarela_sesion};
  const u = s.purchase_units[0];
  assert.equal(u.amount.value,'799.00');
  assert.equal(u.amount.breakdown.item_total.value,'699.00');
  assert.equal(u.amount.breakdown.shipping.value,'100.00');
  assert.equal(ordenCorrecta(p,[linea],s),true);
  for (const alterar of [u=>u.amount.value='699.00',u=>u.amount.currency_code='USD',u=>u.payee.merchant_id='OTRO',
    u=>u.shipping.address.country_code='US',u=>u.items[0].sku='playera-tony-l',u=>u.amount.breakdown.shipping.value='200.00',
    u=>u.amount.breakdown.tax_total={value:'1.00',currency_code:'MXN'}]){
    const otra = structuredClone(s); alterar(otra.purchase_units[0]);
    assert.equal(ordenCorrecta(p,[linea],otra),false);
  }
  const dos = detallePayPal({...p,subtotal_centavos:139800,total_centavos:149800},[linea,{...linea,variante_id:'playera-tazos-l',talla:'L'}]);
  assert.equal(dos.purchase_units[0].amount.value,'1498.00');
  assert.equal(dos.purchase_units[0].amount.breakdown.shipping.value,'100.00');
});

test('PayPal rechaza tarjetas extranjeras y datos incompletos aun con envío MX',()=>{
  const tarjeta = (pais,fac)=>({payment_source:{card:{bin_details:{bin_country_code:pais},billing_address:{country_code:fac}}}});
  assert.equal(fuenteMexicana(tarjeta('MX','MX')),true);
  for (const otro of ['US','CA',null,undefined]){
    assert.equal(fuenteMexicana(tarjeta(otro,'MX')),false);
    assert.equal(fuenteMexicana(tarjeta('MX',otro)),false);
  }
  assert.equal(fuenteMexicana({payment_source:{paypal:{address:{country_code:'MX'}}}}),false);
});

test('solo una captura final completa por exactamente $799 MXN confirma el pedido',()=>{
  const c = {id:'CAPTURE1234567',amount:{currency_code:'MXN',value:'799.00'},final_capture:true,status:'COMPLETED'};
  const validar = (...captures)=>capturaConfirmada(p,{status:'COMPLETED',purchase_units:[{payments:{captures}}]});
  assert.equal(validar(c),c.id);
  assert.equal(validar({...c,status:'PENDING'}),null);
  assert.equal(validar(c,c),null);
  assert.equal(validar({...c,amount:{currency_code:'USD',value:'799.00'}}),null);
});

import {facturacionMX} from '../api/_lib/facturacion-mx.js';
test('la facturación se verifica en el servidor antes de reservar una prenda', () => {
  const fac={pais:'MX',calle:'Juárez 10',colonia:'Centro',estado:'CDMX',ciudad:'Cuauhtémoc',cp:'06000'};
  assert.equal(facturacionMX(fac).admin_area_1,'Ciudad de México');
  for(const cambio of [{pais:'US'},{pais:'CA'},{estado:'California'},{estado:'Texas'},{cp:'00000'},{cp:'06B00'},{colonia:''}]){
    assert.throws(()=>facturacionMX({...fac,...cambio}),e=>e.estado===422);
  }
});
test('el cliente nunca puede habilitar la validación alternativa en producción ni omitir el BIN', t=>{
  preparar(t);
  const mx={payment_source:{card:{bin_details:{bin_country_code:'MX'}}}};
  const datos={direccion:{facturacion_pais:'MX'}};
  assert.equal(fuenteMexicana(mx,datos),true);
  assert.equal(fuenteMexicana(mx,{}),false);
  process.env.VERCEL_ENV='production';
  process.env.TONY_PAYPAL_ACTIVO='real';
  delete process.env.TONY_PAYPAL_FACTURACION;
  assert.equal(fuenteMexicana(mx,datos),false);
  assert.equal(pasarelaTienda().disponible,false);
  process.env.TONY_PAYPAL_FACTURACION='servidor-mx';
  assert.equal(fuenteMexicana(mx,datos),true);
  for(const code of ['US','CA',null,undefined]) {
    const copia=structuredClone(mx);copia.payment_source.card.bin_details.bin_country_code=code;
    assert.equal(fuenteMexicana(copia,datos),false);
  }
  mx.payment_source.card.billing_address={country_code:'US'};
  assert.equal(fuenteMexicana(mx,datos),false);
});
