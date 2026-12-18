import { ErrorHttp } from './http.js';

export const PRECIO = 69900;
export const ENVIO = 10000;
export const POLITICA = 'tony_mx_v1';
export const TARIFA = Object.freeze({
  moneda: 'mxn', envio_centavos: ENVIO, envio_descripcion: 'Envío obligatorio por pedido', paises_envio: ['MX'],
});
export const enMexico = request => request.headers.get('x-vercel-ip-country') === 'MX';
export const MENSAJE_MX = 'Solo aceptamos compras desde México con envío, facturación y tarjeta de México.';

export function importesValidos(p, lineas) {
  return p.moneda === 'mxn' && p.direccion?.pais === 'MX' && p.envio_centavos === ENVIO &&
    p.subtotal_centavos + ENVIO === p.total_centavos &&
    lineas.length > 0 && lineas.every(l => /^(playera-tony|playera-tazos)-(s|m|l|xl)$/.test(l.variante_id)) &&
    lineas.every(l => Number.isInteger(l.cantidad) && l.cantidad > 0 && l.precio_unitario_centavos === PRECIO &&
      l.importe_centavos === l.cantidad * PRECIO) &&
    lineas.reduce((sum, l) => sum + l.importe_centavos, 0) === p.subtotal_centavos;
}

// La base se comparte con Preview. Solo producción hace el corte, bajo bloqueo
// transaccional. Archivar la clave vieja impide que despliegues USD vendan en MXN
// con su flujo anterior de captura automática. No se modifica ningún pedido.
export async function activarTarifa(c) {
  await c.query("select pg_advisory_xact_lock(20261218)");
  const actual = await c.query("select valor from ajustes where clave='tienda_mx_v1'");
  if (actual.rowCount) return actual.rows[0].valor;
  const vieja = await c.query("select valor from ajustes where clave='tienda' for update");
  const v = vieja.rows[0]?.valor;
  if (v?.moneda !== 'usd' || v.envio_centavos !== 800) throw new Error('Tarifa previa inesperada');
  const actualizadas = await c.query(`update variantes set precio_centavos = $1
    where producto_id in ('playera-tony','playera-ranger','playera-tazos')
      and talla in ('S','M','L','XL') and precio_centavos = 3500 returning id`, [PRECIO]);
  if (actualizadas.rowCount !== 12) throw new Error('Catálogo previo inesperado');
  await c.query("update ajustes set clave='tienda_usd_v1', actualizado=now() where clave='tienda'");
  await c.query("insert into ajustes(clave,valor) values ('tienda_mx_v1',$1)", [TARIFA]);
  return TARIFA;
}

export function validarTarifa(v) {
  if (v?.moneda !== 'mxn' || v.envio_centavos !== ENVIO || v.paises_envio?.length !== 1 || v.paises_envio[0] !== 'MX') {
    throw new ErrorHttp(503, 'cobertura_sin_definir', 'No pudimos verificar la tarifa para México.');
  }
  return { ...TARIFA };
}
