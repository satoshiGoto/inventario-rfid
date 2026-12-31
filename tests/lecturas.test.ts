import type pg from 'pg';
import { crearProcesador, ErrorUidInvalido, normalizarUid } from '../src/server/lecturas.js';
import { buscarPorUid, cambiarModo, listarMovimientos } from '../src/server/repositorio.js';
import { reiniciarDemo } from '../src/server/semilla.js';
import { prepararDbDePrueba, vaciar } from './ayuda.js';

let pool: pg.Pool;
let t = 0;
let procesar: ReturnType<typeof crearProcesador>;

beforeAll(async () => { pool = await prepararDbDePrueba(); });
beforeEach(async () => {
  await vaciar(pool);
  await reiniciarDemo(pool);
  t = 0;
  procesar = crearProcesador(pool, { ahora: () => t });
});
afterAll(async () => { await pool.end(); });

test('entrada suma 1 al producto de la etiqueta', async () => {
  const r = await procesar('04A1B2C3', 'simulador');
  expect(r.resultado).toBe('entrada');
  expect(r.producto?.stock).toBe(13);
  expect(r.movimiento).toMatchObject({ tipo: 'entrada', resultado: 'ok', origen: 'simulador' });
});

test('salida con stock 0 da sin_stock y queda en el feed', async () => {
  await cambiarModo(pool, 'salida');
  expect((await procesar('04F60718', 'lector')).resultado).toBe('salida'); // aceite: 1 → 0
  t += 3000;
  const r = await procesar('04F60718', 'lector');
  expect(r.resultado).toBe('sin_stock');
  expect(r.producto?.stock).toBe(0);
  expect((await listarMovimientos(pool))[0]!.resultado).toBe('sin_stock');
});

test('etiqueta desconocida da etiqueta_nueva sin tocar el stock', async () => {
  const r = await procesar('DEADBEEF', 'simulador');
  expect(r).toMatchObject({ resultado: 'etiqueta_nueva', producto: null });
  expect(r.movimiento).toMatchObject({ productoId: null, uidEtiqueta: 'DEADBEEF', resultado: 'etiqueta_nueva' });
});

test('la misma etiqueta antes de 2 s se ignora; después vuelve a contar', async () => {
  await procesar('04A1B2C3', 'lector');
  t += 1999;
  expect((await procesar('04A1B2C3', 'lector')).resultado).toBe('ignorada');
  t += 1;
  expect((await procesar('04A1B2C3', 'lector')).producto?.stock).toBe(14);
});

test('la ventana es por etiqueta: dos etiquetas en el mismo instante cuentan', async () => {
  expect((await procesar('04A1B2C3', 'lector')).resultado).toBe('entrada');
  expect((await procesar('04B2C3D4', 'lector')).resultado).toBe('entrada');
});

test('UID con minúsculas y separadores es la misma etiqueta', async () => {
  expect((await procesar('04:a1:b2:c3', 'lector')).producto?.sku).toBe('YER-1KG');
  expect(normalizarUid(' 04 a1-b2 c3 ')).toBe('04A1B2C3');
  expect(() => normalizarUid('zz')).toThrow(ErrorUidInvalido);
});

test('dos salidas simultáneas con stock 1: una sale, la otra sin_stock', async () => {
  await cambiarModo(pool, 'salida');
  const p1 = crearProcesador(pool);
  const p2 = crearProcesador(pool);
  const resultados = (await Promise.all([p1('04F60718', 'lector'), p2('04F60718', 'simulador')]))
    .map((r) => r.resultado)
    .sort();
  expect(resultados).toEqual(['salida', 'sin_stock']);
  expect((await buscarPorUid(pool, '04F60718'))?.stock).toBe(0);
});
