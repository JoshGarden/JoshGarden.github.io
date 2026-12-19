import { ErrorHttp, json, manejar } from '../_lib/http.js';
import { esAdmin, merchAbierta } from '../_lib/seguridad.js';
import { ajustesTienda, faltantesCompra, retirado } from '../_lib/tienda.js';
import { pasarelaTienda as pasarela } from '../_lib/paypal.js';
import { q } from '../_lib/db.js';

/*
 * ¿Lista para vender? Authorization: Bearer ADMIN_KEY. Solo informa (nunca abre la tienda ni muestra secretos):
 * qué falta para que el público compre, modo de pago, cobertura, existencias confirmadas y la migración de envío.
 */
export const GET = manejar(async request => {
  if (!esAdmin(request)) throw new ErrorHttp(401, 'no_autorizado', 'No autorizado');
  const p = pasarela();
  const faltan = faltantesCompra({ publico: true, pasarela: p });
  let ajustes = null;
  try { ajustes = await ajustesTienda(); } catch (e) { faltan.push(e.codigo || 'ajustes de tienda'); }
  if (ajustes && !ajustes.paises_envio) faltan.push('ajustes.tienda.paises_envio (cobertura)');
  const variantes = (await q(
    `select v.id, v.producto_id, v.stock, v.precio_centavos from variantes v join productos p on p.id = v.producto_id where p.activo and v.activo order by v.id`,
  )).rows;
  const conStock = variantes.filter(v => !retirado(v.producto_id) && Number.isInteger(v.stock) && v.stock > 0 && Number.isInteger(v.precio_centavos));
  if (!conStock.length) faltan.push('existencias confirmadas (variantes.stock > 0)');
  const migracion = (await q(`select count(*)::int n from information_schema.columns where table_name = 'pedidos' and column_name = 'envio_estado'`)).rows[0].n === 1;
  if (!migracion) faltan.push('migración db/migracion-2026-12-17-envio.sql');
  return json({
    ok: true, lista_para_publico: faltan.length === 0, faltan,
    merch: merchAbierta() ? 'abierta' : 'cerrada', modo_pago: p.modo, pago_disponible: p.disponible, proveedor: p.proveedor || 'stripe',
    moneda: ajustes?.moneda ?? null, envio_centavos: ajustes?.envio_centavos ?? null, paises_envio: ajustes?.paises_envio ?? null,
    variantes: variantes.map(v => ({ id: v.id, stock: retirado(v.producto_id) ? 0 : v.stock, retirado: retirado(v.producto_id), precio_centavos: v.precio_centavos })),
    migracion_envio: migracion,
  });
});
