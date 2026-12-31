import type pg from 'pg';
import { cambiarModo, crearProducto, listarProductos, obtenerModo } from '../src/server/repositorio.js';
import { reiniciarDemo, sembrarSiVacio } from '../src/server/semilla.js';
import { prepararDbDePrueba, vaciar } from './ayuda.js';

let pool: pg.Pool;
beforeAll(async () => { pool = await prepararDbDePrueba(); });
beforeEach(async () => { await vaciar(pool); });
afterAll(async () => { await pool.end(); });

test('reiniciarDemo deja los 6 productos y el modo en entrada', async () => {
  await cambiarModo(pool, 'salida');
  await reiniciarDemo(pool);
  const productos = await listarProductos(pool);
  expect(productos).toHaveLength(6);
  expect(productos.find((p) => p.sku === 'ACE-900')?.stock).toBe(1);
  expect(await obtenerModo(pool)).toBe('entrada');
});

test('crearProducto con una etiqueta ya asignada lanza ErrorDuplicado', async () => {
  await reiniciarDemo(pool);
  await expect(crearProducto(pool, { nombre: 'Otro', sku: 'OTR-1', uidEtiqueta: '04A1B2C3' }))
    .rejects.toMatchObject({ campo: 'uidEtiqueta' });
  expect(await listarProductos(pool)).toHaveLength(6);
});

test('crearProducto con un SKU repetido lanza ErrorDuplicado de sku', async () => {
  await reiniciarDemo(pool);
  await expect(crearProducto(pool, { nombre: 'Otro', sku: 'YER-1KG', uidEtiqueta: 'ABCD0001' }))
    .rejects.toMatchObject({ campo: 'sku' });
});

test('sembrarSiVacio no pisa datos existentes', async () => {
  await reiniciarDemo(pool);
  await crearProducto(pool, { nombre: 'Extra', sku: 'EXT-1', uidEtiqueta: 'ABCD1234' });
  expect(await sembrarSiVacio(pool)).toBe(false);
  expect(await listarProductos(pool)).toHaveLength(7);
});

test('sembrarSiVacio siembra cuando no hay productos', async () => {
  expect(await sembrarSiVacio(pool)).toBe(true);
  expect(await listarProductos(pool)).toHaveLength(6);
});
