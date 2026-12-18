// Solo para bases nuevas. No reiniciar inventario ni sobrescribir pedidos.
import { TARIFA, PRECIO } from '../api/_lib/tarifa.js';
import pg from 'pg';

const PRODUCTOS = [
  { id: 'playera-tony', nombre: 'Playera Tony', imagen: 'assets/playera-tony.webp', orden: 1 },
  { id: 'playera-ranger', nombre: 'Playera Ranger', imagen: 'assets/playera-ranger.webp', orden: 2 },
  { id: 'playera-tazos', nombre: 'Playera Tazos', imagen: 'assets/playera-tazos.webp', orden: 3 },
];
const TALLAS = ['S', 'M', 'L', 'XL'];


const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
await c.connect();
try {
  await c.query('begin');
  await c.query(
    `insert into ajustes (clave, valor) select 'tienda_mx_v1', $1 where not exists(select 1 from ajustes where clave = 'tienda') on conflict (clave) do nothing`,
    [TARIFA],
  );
  for (const p of PRODUCTOS) {
    await c.query(
      `insert into productos (id, nombre, imagen, orden, activo) values ($1,$2,$3,$4,true) on conflict (id) do nothing`,
      [p.id, p.nombre, p.imagen, p.orden],
    );
    for (const [i, talla] of TALLAS.entries()) {
      await c.query(
        `insert into variantes (id, producto_id, talla, orden, precio_centavos, stock, activo)
         values ($1,$2,$3,$4,$5,null,true) on conflict (id) do nothing`,
        [`${p.id}-${talla.toLowerCase()}`, p.id, talla, i, PRECIO],
      );
    }
  }
  await c.query('commit');
  const r = await c.query(`select v.id, v.precio_centavos, v.stock, v.activo from variantes v order by v.id`);
  console.table(r.rows);
} catch (e) {
  await c.query('rollback');
  throw e;
} finally {
  await c.end();
}
