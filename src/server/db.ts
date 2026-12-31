import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const carpetaMigraciones = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migraciones');

const HOSTS_LOCALES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * En local, sin SSL. En la nube (Neon), SSL con el certificado verificado.
 * Se quita "sslmode" de la URL para que no pise esta configuración.
 */
export function configurarConexion(url: string): { connectionString: string; ssl: false | { rejectUnauthorized: true } } {
  const u = new URL(url);
  if (HOSTS_LOCALES.has(u.hostname)) return { connectionString: url, ssl: false };
  u.searchParams.delete('sslmode');
  return { connectionString: u.toString(), ssl: { rejectUnauthorized: true } };
}

export function crearPool(url: string): pg.Pool {
  return new pg.Pool({ ...configurarConexion(url), max: 5 });
}

export async function migrar(pool: pg.Pool): Promise<void> {
  await pool.query(
    'create table if not exists migraciones_aplicadas (nombre text primary key, aplicada_en timestamptz not null default now())',
  );
  const { rows } = await pool.query<{ nombre: string }>('select nombre from migraciones_aplicadas');
  const aplicadas = new Set(rows.map((r) => r.nombre));
  const archivos = (await readdir(carpetaMigraciones)).filter((f) => f.endsWith('.sql')).sort();

  for (const archivo of archivos) {
    if (aplicadas.has(archivo)) continue;
    const sql = await readFile(path.join(carpetaMigraciones, archivo), 'utf8');
    const cliente = await pool.connect();
    try {
      await cliente.query('begin');
      await cliente.query(sql);
      await cliente.query('insert into migraciones_aplicadas (nombre) values ($1)', [archivo]);
      await cliente.query('commit');
    } catch (error) {
      await cliente.query('rollback');
      throw error;
    } finally {
      cliente.release();
    }
  }
}
