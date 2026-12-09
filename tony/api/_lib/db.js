import pg from 'pg';

let pool;

export function db() {
  if (!pool) {
    // sslmode=require ya se trata como verify-full en pg 8; se explicita para no llenar los registros de avisos.
    const cadena = process.env.DATABASE_URL?.replace(/sslmode=(require|prefer|verify-ca)\b/, 'sslmode=verify-full');
    if (!cadena) throw new Error('DATABASE_URL no configurada');
    pool = new pg.Pool({ connectionString: cadena, max: 3, idleTimeoutMillis: 5000, connectionTimeoutMillis: 8000 });
    pool.on('error', () => {});
  }
  return pool;
}

export const q = (texto, valores) => db().query(texto, valores);

export async function tx(fn) {
  const cliente = await db().connect();
  try {
    await cliente.query('begin');
    const r = await fn(cliente);
    await cliente.query('commit');
    return r;
  } catch (e) {
    try { await cliente.query('rollback'); } catch { /* conexión caída */ }
    throw e;
  } finally {
    cliente.release();
  }
}
