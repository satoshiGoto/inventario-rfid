import { cargarConfig } from '../src/server/config.js';
import { migrar } from '../src/server/db.js';
import { prepararDbDePrueba } from './ayuda.js';

test('migrar crea las tablas y el lector arranca en modo entrada', async () => {
  const pool = await prepararDbDePrueba();
  const { rows } = await pool.query('select modo from lector where id = 1');
  expect(rows).toEqual([{ modo: 'entrada' }]);
  await migrar(pool); // segunda vez: no falla
  await pool.end();
});

test('stock negativo viola la restricción', async () => {
  const pool = await prepararDbDePrueba();
  await expect(
    pool.query("insert into productos (nombre, sku, uid_etiqueta, stock) values ('x','X1','AA',-1)"),
  ).rejects.toThrow(/check/);
  await pool.end();
});

test('cargarConfig exige DATABASE_URL y API_KEY', () => {
  expect(() => cargarConfig({ API_KEY: 'k' })).toThrow(/DATABASE_URL/);
  expect(() => cargarConfig({ DATABASE_URL: 'postgres://x' })).toThrow(/API_KEY/);
  expect(cargarConfig({ DATABASE_URL: 'postgres://x', API_KEY: 'k' }).port).toBe(3000);
});
