// SOLO en la rama privada de pruebas. Nunca usa inventario, pedidos reales o correos.
import {randomUUID} from 'node:crypto';
import {pasarelaTienda,crearOrdenPayPal,consultarPayPal,ordenCorrecta,fuenteMexicana,capturaConfirmada,capturarPayPal} from './_lib/paypal.js';
const lineas=[{variante_id:'playera-tony-m',producto_nombre:'Playera Tony',talla:'M',cantidad:1,precio_unitario_centavos:69900,importe_centavos:69900}];
const pedido=id=>({id,folio:'TA-'+id.substring(0,6).toUpperCase(),nombre:'Cliente de Prueba',modo:'prueba',direccion:{facturacion_pais:'MX',pais:'MX',calle:'Avenida Juarez 10',colonia:'Centro',ciudad:'Cuauhtemoc',estado:'Ciudad de Mexico',cp:'06000'},subtotal_centavos:69900,envio_centavos:10000,total_centavos:79900,moneda:'mxn'});
function permitido(){
  const p=pasarelaTienda();
  return process.env.VERCEL_ENV==='preview'&&p.proveedor==='paypal'&&p.modo==='prueba'&&p.disponible;
}
const json=v=>Response.json(v,{headers:{'cache-control':'no-store'}});
export async function POST(request){
  if(!permitido()||request.headers.get('origin')!=='https://'+request.headers.get('host')||request.headers.get('x-prueba')!=='tony-sandbox')return new Response(null,{status:403});
  try{
    const {ref,orden,accion}=await request.json();
    if(accion==='crear'){
      const p=pedido(randomUUID());
      const creada=await crearOrdenPayPal({pedido:p,lineas,facturacion:p.direccion});
      return json({ok:true,ref:p.id,orden:creada.id});
    }
    if(!/^[a-f0-9-]{36}$/.test(ref)||!/^[A-Z0-9]{10,32}$/.test(orden))return json({ok:false});
    const p=pedido(ref);p.pasarela_sesion=orden;
    const s=await consultarPayPal(orden);
    const datos={estado:s.status,valida:ordenCorrecta(p,lineas,s),tipo:Object.keys(s.payment_source||{}),campos:Object.keys(s.payment_source?.card||{}),paisEscrito:s.payer?.address?.country_code||'sin_dato',
       facturacion:s.payment_source?.card?.billing_address?.country_code||'sin_dato',
       emision:s.payment_source?.card?.bin_details?.bin_country_code||'sin_dato',mexicana:fuenteMexicana(s,p),captura:false};
    if(accion==='confirmar'&&datos.valida&&datos.mexicana&&datos.estado==='APPROVED'&&request.headers.get('x-vercel-ip-country')==='MX'){
       await capturarPayPal(p);
       const final=await consultarPayPal(orden);
       datos.captura=Boolean(capturaConfirmada(p,final));
       datos.confirmada=ordenCorrecta(p,lineas,final);
       datos.statusFinal=final.status;
       datos.importe=final.purchase_units?.[0]?.payments?.captures?.[0]?.amount;
       datos.facturacionFinal=final.payment_source?.card?.billing_address?.country_code||'sin_dato';
    }
    return json(datos);
  }catch(e){return json({error:/^(PayPal HTTP|Orden PayPal inesperada)/.test(e.message)?e.message.slice(0,79):'Error en la prueba'});}
}
export async function GET(){
  if(!permitido())return new Response('Sandbox inactivo',{status:404});
  return new Response(`<!doctype html><html lang="es"><meta charset="utf-8"><title>Prueba de PayPal · Tony MX</title>
  <style>body{max-width:430px;margin:42px auto;font:16px system-ui}section{border:1px solid #888;height:46px;margin:8px 0}pre{white-space:pre-wrap}button{padding:12px;font-size:16px}</style>
  <h1>PayPal Sandbox · México</h1><p>Solo tarjetas ficticias de prueba. Sin dinero real.</p><p>Playera Tony M $699 + envío $100 = $799 MXN</p>
  <pre id="log">Conectando…</pre>
  <section id="ppNombre"></section><section id="ppNumero"></section><section id="ppFecha"></section><section id="ppCodigo"></section>
  <button id="test" disabled>Simular compra de prueba</button> <button id="ver" disabled>Consultar estado de prueba</button>
  <script type="module">
  import {prepararTarjeta} from '/paypal-tarjeta.js';
  let orden,ref;
  const texto=document.getElementById('log'),btn=document.getElementById('test'),ver=document.getElementById('ver');
  const api=async accion=>await(await fetch('/api/paypal-sandbox',{method:'POST',headers:{'content-type':'application/json','x-prueba':'tony-sandbox'},body:JSON.stringify({accion,orden,ref})})).json();
  const revisar=async accion=>{texto.textContent=JSON.stringify(await api(accion))};
  ver.onclick=()=>revisar('ver');
  try{
    const d=await api('crear');
    if(!d.ok)throw Error(d.error||'Orden fallida');
    orden=d.orden;ref=d.ref;ver.disabled=false;texto.textContent='Orden de prueba creada y validada.';
    const enviar=await prepararTarjeta({cliente:${JSON.stringify(process.env.TONY_PAYPAL_CLIENT_ID)},crear:async()=>orden,completar:async id=>{if(id===orden)await revisar('confirmar')},fallo:()=>{texto.textContent='Error del formulario de PayPal. Consulta el estado.'}});
    btn.disabled=false;texto.textContent+=' Campos preparados.';
    btn.onclick=async()=>{btn.disabled=true;texto.textContent='Procesando en sandbox…';try{await enviar({calle:'Avenida Juarez 10',colonia:'Centro',ciudad:'Cuauhtemoc',estado:'Ciudad de Mexico',cp:'06000'})}catch{texto.textContent='No se pudo enviar la tarjeta de prueba.'}};
  }catch(e){texto.textContent+= ' '+ (/^(PayPal HTTP|Orden PayPal inesperada|Tarjetas no disponibles|SDK no disponible)/.test(e.message)?e.message:'No fue posible preparar el formulario.')}
  </script></html>`,{headers:{'Content-Type':'text/html;charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer','x-robots-tag':'noindex'}});
}
