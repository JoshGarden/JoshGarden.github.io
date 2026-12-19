import {ErrorHttp} from './http.js';

const estados = [
  ['Ciudad de México','CDMX','DF','Distrito Federal','CMX'], ['Aguascalientes','Ags','AGU'],
  ['Baja California','BC','BCN','Baja California Norte'], ['Baja California Sur','BCS'],
  ['Campeche','Camp','CAM'], ['Coahuila','Coahuila de Zaragoza','COA','Coah'], ['Colima','COL'],
  ['Chiapas','CHP','Chis'], ['Chihuahua','CHH','Chih'], ['Durango','Dgo','DUR'],
  ['Guanajuato','Gto','GUA'], ['Guerrero','Gro','GRO'], ['Hidalgo','Hgo','HID'], ['Jalisco','Jal'],
  ['Estado de México','México','Edo Mex','Edomex','MEX','Edo de México'], ['Michoacán','Michoacán de Ocampo','Mich','MIC'],
  ['Morelos','Mor'], ['Nayarit','Nay'], ['Nuevo León','NL','NLE'], ['Oaxaca','Oax'],
  ['Puebla','Pue'], ['Querétaro','Qro','QUE','Querétaro de Arteaga'], ['Quintana Roo','Q Roo','Qroo','ROO'],
  ['San Luis Potosí','SLP'], ['Sinaloa','Sin'], ['Sonora','Son'], ['Tabasco','Tab'],
  ['Tamaulipas','Tamps','TAM'], ['Tlaxcala','Tlax','TLA'], ['Veracruz','Veracruz de Ignacio de la Llave','Ver'],
  ['Yucatán','Yuc'], ['Zacatecas','Zac']
];
const normalizar = s => s.normalize('NFD').replace(/[\u0300-\u036f.\s]/g,'').toLowerCase();
const porNombre = new Map(estados.flatMap(opciones=>opciones.map(k=>[normalizar(k),opciones[0]])));

// No se registra la dirección de facturación. Se valida, se envía a PayPal al
// crear la orden y se conserva únicamente el país declarado en el pedido.
export function facturacionMX(dir) {
  const valor = k => typeof dir?.[k] === 'string' ? dir[k].trim().replace(/\s+/g,' ') : '';
  const calle=valor('calle'),colonia=valor('colonia'),ciudad=valor('ciudad'),cp=valor('cp');
  const estado=porNombre.get(normalizar(valor('estado')));
  if (valor('pais')!=='MX'||!estado||!/^(?!00|17|18|19)\d{5}$/.test(cp)||
      calle.length<4||calle.length>120||!(/\d|\bs\/?n\b/i.test(calle))||
      !colonia||colonia.length>120||ciudad.length<2||ciudad.length>120) {
    throw new ErrorHttp(422,'facturacion_mx','Revisa la dirección de facturación. Debe incluir un estado, una colonia y un código postal de México.');
  }
  return {address_line_1:calle,address_line_2:colonia,admin_area_2:ciudad,admin_area_1:estado,
    postal_code:cp,country_code:'MX'};
}
