// Siembra el catálogo inicial. Idempotente: no pisa precios ni existencias ya editados.
// Valores autorizados por Israel el 8 dic 2026 como iniciales editables:
//   US$35 por playera, US$8 de envío por pedido, tallas S/M/L/XL.
// Existencias: SIN CONFIRMAR (stock null) → solo se pueden probar en modo prueba, nunca vender en real.
// Uso: DATABASE_URL=… node scripts/sembrar-catalogo.mjs
import pg from 'pg';

const PRODUCTOS = [
  { id: 'playera-tony', nombre: 'Playera Tony', imagen: 'assets/playera-tony.webp', orden: 1 },
  { id: 'playera-ranger', nombre: 'Playera Ranger', imagen: 'assets/playera-ranger.webp', orden: 2 },
  { id: 'playera-tazos', nombre: 'Playera Tazos', imagen: 'assets/playera-tazos.webp', orden: 3 },
];
const TALLAS = ['S', 'M', 'L', 'XL'];
const PRECIO = 3500;

const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
await c.connect();
try {
  await c.query('begin');
  await c.query(
    `insert into ajustes (clave, valor) values ('tienda', $1) on conflict (clave) do nothing`,
    [{ moneda: 'usd', envio_centavos: 800, envio_descripcion: 'Envío por pedido', paises_envio: null }],
  );
  // Cobertura de envío SIN CONFIRMAR: null bloquea el checkout real. Se llena con códigos ISO (p. ej. ["MX"])
  // cuando Israel confirme a qué países se envía. No se pisa un valor ya definido.
  await c.query(
    `update ajustes set valor = valor || '{"paises_envio": null}'::jsonb, actualizado = now()
      where clave = 'tienda' and not (valor ? 'paises_envio')`,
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
