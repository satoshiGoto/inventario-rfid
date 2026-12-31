import type pg from 'pg';
import { crearPool, migrar } from '../src/server/db.js';

const URL_PRUEBA = process.env.DATABASE_URL_TEST ?? 'postgres://rfid:rfid@localhost:5434/rfid_test';

/** Base de pruebas limpia: borra el esquema, migra y devuelve el pool. */
export async function prepararDbDePrueba(): Promise<pg.Pool> {
  const pool = crearPool(URL_PRUEBA);
  await pool.query('drop schema public cascade; create schema public;');
  await migrar(pool);
  return pool;
}

export async function vaciar(pool: pg.Pool): Promise<void> {
  await pool.query('truncate productos, movimientos restart identity cascade');
  await pool.query("update lector set modo = 'entrada' where id = 1");
}
