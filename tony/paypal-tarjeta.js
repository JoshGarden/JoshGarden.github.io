// Los cuatro campos de tarjeta son iframes de PayPal. La tienda no lee sus valores.
export async function prepararTarjeta({cliente, crear, completar, fallo}) {
  await new Promise((resolve, reject) => {
    const js = document.createElement('script');
    const params = new URLSearchParams({'client-id':cliente,currency:'MXN',intent:'capture',
      components:'card-fields',locale:'es_MX'});
    js.src = 'https://www.paypal.com/sdk/js?' + params;
    js.onload = resolve;
    js.onerror = () => reject(Error('SDK no disponible'));
    document.head.append(js);
  });
  const campos = window.paypal.CardFields({
    createOrder: crear, onApprove: datos => completar(datos.orderID), onError: fallo,
    style: { input:{'font-size':'16px', color:'#141414'}, '.invalid':{color:'#ae111a'} }
  });
  if (!campos.isEligible()) throw Error('Tarjetas no disponibles');
  await Promise.all([campos.NameField().render('#ppNombre'), campos.NumberField().render('#ppNumero'),
    campos.ExpiryField().render('#ppFecha'), campos.CVVField().render('#ppCodigo')]);
  return direccion => campos.submit({billingAddress:{
    addressLine1:direccion.calle, addressLine2:direccion.colonia, adminArea1:direccion.estado,
    adminArea2:direccion.ciudad, postalCode:direccion.cp, countryCode:'MX'
  }});
}
