// Aplica db/esquema.sql a DATABASE_URL. Uso: DATABASE_URL=… node scripts/migrar.mjs
import { readFile } from 'node:fs/promises';
import pg from 'pg';

const sql = await readFile(new URL('../db/esquema.sql', import.meta.url), 'utf8');
const cliente = new pg.Client({ connectionString: process.env.DATABASE_URL });
await cliente.connect();
try {
  await cliente.query(sql);
  const t = await cliente.query(`select table_name from information_schema.tables where table_schema = 'public' order by 1`);
  console.log('esquema aplicado:', t.rows.map(r => r.table_name).join(', '));
} finally {
  await cliente.end();
}
