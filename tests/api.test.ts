import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { construirApp } from '../src/server/app.js';
import { BusEventos, type Evento } from '../src/server/eventos.js';
import { reiniciarDemo } from '../src/server/semilla.js';
import { prepararDbDePrueba, vaciar } from './ayuda.js';

let pool: pg.Pool;
let bus: BusEventos;
let app: FastifyInstance;

beforeAll(async () => { pool = await prepararDbDePrueba(); });
beforeEach(async () => {
  await vaciar(pool);
  await reiniciarDemo(pool);
  bus = new BusEventos();
  app = await construirApp({ pool, bus, config: { databaseUrl: '', apiKey: 'clave-test', port: 0, trustProxy: 1 } });
});
afterEach(async () => { await app.close(); });
afterAll(async () => { await pool.end(); });

test('GET /api/salud responde ok', async () => {
  const r = await app.inject({ method: 'GET', url: '/api/salud' });
  expect(r.statusCode).toBe(200);
  expect(r.json()).toEqual({ ok: true });
});

test('POST /api/lecturas sin API key responde 401', async () => {
  const r = await app.inject({ method: 'POST', url: '/api/lecturas', payload: { uid: '04A1B2C3' } });
  expect(r.statusCode).toBe(401);
  expect(r.json()).toEqual({ error: 'API key inválida' });
});

test('POST /api/lecturas con API key procesa y emite lectura', async () => {
  const eventos: Evento[] = [];
  bus.suscribir((e) => eventos.push(e));
  const r = await app.inject({
    method: 'POST', url: '/api/lecturas',
    headers: { 'x-api-key': 'clave-test' }, payload: { uid: '04a1b2c3' },
  });
  expect(r.json()).toMatchObject({ resultado: 'entrada', producto: { stock: 13 } });
  expect(eventos.map((e) => e.tipo)).toEqual(['lectura']);
});

test('POST /api/lecturas con UID inválido responde 400', async () => {
  const r = await app.inject({
    method: 'POST', url: '/api/lecturas', headers: { 'x-api-key': 'clave-test' }, payload: { uid: 'zz' },
  });
  expect(r.statusCode).toBe(400);
  expect(r.json()).toEqual({ error: 'UID inválido' });
});

test('una lectura ignorada no emite eventos', async () => {
  const eventos: Evento[] = [];
  await app.inject({ method: 'POST', url: '/api/simular', payload: { uid: '04A1B2C3' } });
  bus.suscribir((e) => eventos.push(e));
  const r = await app.inject({ method: 'POST', url: '/api/simular', payload: { uid: '04A1B2C3' } });
  expect(r.json().resultado).toBe('ignorada');
  expect(eventos).toEqual([]);
});

test('POST /api/productos crea el producto y emite producto', async () => {
  const eventos: Evento[] = [];
  bus.suscribir((e) => eventos.push(e));
  const r = await app.inject({
    method: 'POST', url: '/api/productos', payload: { nombre: 'Mandioca 1 kg', sku: 'MAN-1KG', uidEtiqueta: 'de:ad:be:ef' },
  });
  expect(r.statusCode).toBe(201);
  expect(r.json()).toMatchObject({ nombre: 'Mandioca 1 kg', uidEtiqueta: 'DEADBEEF', stock: 0 });
  expect(eventos.map((e) => e.tipo)).toEqual(['producto']);
});

test('POST /api/productos con etiqueta repetida responde 409 con mensaje', async () => {
  const r = await app.inject({
    method: 'POST', url: '/api/productos', payload: { nombre: 'Otro', sku: 'OTR-1', uidEtiqueta: '04A1B2C3' },
  });
  expect(r.statusCode).toBe(409);
  expect(r.json().error).toBe('Esa etiqueta ya está asignada a otro producto');
});

test('GET /api/productos y /api/movimientos devuelven los datos', async () => {
  await app.inject({ method: 'POST', url: '/api/simular', payload: { uid: '04A1B2C3' } });
  expect((await app.inject({ method: 'GET', url: '/api/productos' })).json()).toHaveLength(6);
  const movimientos = (await app.inject({ method: 'GET', url: '/api/movimientos?limite=10' })).json();
  expect(movimientos).toHaveLength(1);
  expect(movimientos[0]).toMatchObject({ productoNombre: 'Yerba mate 1 kg', origen: 'simulador' });
  expect((await app.inject({ method: 'GET', url: '/api/movimientos?limite=0' })).statusCode).toBe(400);
});

test('PUT /api/lector/modo cambia el modo y rechaza valores inválidos', async () => {
  expect((await app.inject({ method: 'PUT', url: '/api/lector/modo', payload: { modo: 'salida' } })).json())
    .toEqual({ modo: 'salida' });
  expect((await app.inject({ method: 'GET', url: '/api/lector/modo' })).json()).toEqual({ modo: 'salida' });
  expect((await app.inject({ method: 'PUT', url: '/api/lector/modo', payload: { modo: 'otro' } })).statusCode)
    .toBe(400);
});

test('POST /api/demo/reiniciar vuelve a los datos de ejemplo y emite reinicio', async () => {
  const eventos: Evento[] = [];
  bus.suscribir((e) => eventos.push(e));
  await app.inject({ method: 'POST', url: '/api/productos', payload: { nombre: 'X', sku: 'X-1', uidEtiqueta: 'ABCD9999' } });
  const r = await app.inject({ method: 'POST', url: '/api/demo/reiniciar' });
  expect(r.json()).toEqual({ ok: true });
  expect((await app.inject({ method: 'GET', url: '/api/productos' })).json()).toHaveLength(6);
  expect(eventos.map((e) => e.tipo)).toEqual(['producto', 'reinicio']);
});

test('/api/simular corta en el pedido 31 del minuto', async () => {
  const codigos: number[] = [];
  for (let i = 0; i < 31; i++) {
    codigos.push((await app.inject({ method: 'POST', url: '/api/simular', payload: { uid: `AB${1000 + i}` } })).statusCode);
  }
  expect(codigos.slice(0, 30).every((c) => c === 200)).toBe(true);
  expect(codigos[30]).toBe(429);
});

test('/api/eventos envía eventos y libera la suscripción al cerrar', async () => {
  await app.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/eventos`;
  const control = new AbortController();
  const res = await fetch(url, { signal: control.signal });
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  await vi.waitFor(() => expect(bus.suscriptores).toBe(1));
  bus.emitir({ tipo: 'modo', datos: { modo: 'salida' } });
  const lector = res.body!.getReader();
  let texto = '';
  while (!texto.includes('event: modo')) {
    const { value } = await lector.read();
    texto += new TextDecoder().decode(value);
  }
  expect(texto).toContain('data: {"modo":"salida"}');
  control.abort();
  await vi.waitFor(() => expect(bus.suscriptores).toBe(0));
});

test('detrás de un proxy, cada visitante tiene su propio cupo del simulador', async () => {
  const pedir = (ip: string, i: number) => app.inject({
    method: 'POST', url: '/api/simular', headers: { 'x-forwarded-for': ip }, payload: { uid: `CD${1000 + i}` },
  });
  for (let i = 0; i < 30; i++) expect((await pedir('9.9.9.9', i)).statusCode).toBe(200);
  expect((await pedir('9.9.9.9', 30)).statusCode).toBe(429);
  expect((await pedir('8.8.8.8', 31)).statusCode).toBe(200);
});

test('close() termina aunque haya un panel conectado por SSE', async () => {
  await app.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/eventos`;
  const res = await fetch(url);
  await vi.waitFor(() => expect(bus.suscriptores).toBe(1));
  const cerro = await Promise.race([
    app.close().then(() => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), 3000)),
  ]);
  expect(cerro).toBe(true);
  await res.body?.cancel().catch(() => {});
});

test('POST /api/productos corta en el pedido 11 del minuto', async () => {
  const codigos: number[] = [];
  for (let i = 0; i < 11; i++) {
    codigos.push((await app.inject({
      method: 'POST', url: '/api/productos', payload: { nombre: `P${i}`, sku: `P-${i}`, uidEtiqueta: `EE${1000 + i}` },
    })).statusCode);
  }
  expect(codigos.slice(0, 10).every((c) => c === 201)).toBe(true);
  expect(codigos[10]).toBe(429);
});

test('no se pueden crear más de 50 productos en la demo', async () => {
  for (let i = 0; i < 44; i++) {
    await pool.query('insert into productos (nombre, sku, uid_etiqueta) values ($1, $2, $3)', [`X${i}`, `X-${i}`, `FF${1000 + i}`]);
  }
  const r = await app.inject({
    method: 'POST', url: '/api/productos', payload: { nombre: 'Uno más', sku: 'MAS-1', uidEtiqueta: 'AA112233' },
  });
  expect(r.statusCode).toBe(409);
  expect(r.json().error).toBe('La demo ya tiene 50 productos. Reiníciala para crear otros.');
});

test('el reinicio limitado avisa de reinicios, no de lecturas', async () => {
  let r;
  for (let i = 0; i < 6; i++) r = await app.inject({ method: 'POST', url: '/api/demo/reiniciar' });
  expect(r!.statusCode).toBe(429);
  expect(r!.json().error).toBe('Demasiados reinicios seguidos. Espera un minuto.');
});

test('el simulador limitado avisa de lecturas', async () => {
  let r;
  for (let i = 0; i < 31; i++) r = await app.inject({ method: 'POST', url: '/api/simular', payload: { uid: `BE${1000 + i}` } });
  expect(r!.json().error).toBe('Demasiadas lecturas seguidas. Espera un minuto.');
});

test('con el tope de conexiones SSE lleno, una conexión nueva recibe 503', async () => {
  await app.close();
  app = await construirApp({
    pool, bus, maxConexionesSse: 1,
    config: { databaseUrl: '', apiKey: 'clave-test', port: 0, trustProxy: 1 },
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/eventos`;
  const control = new AbortController();
  await fetch(url, { signal: control.signal });
  await vi.waitFor(() => expect(bus.suscriptores).toBe(1));
  const segunda = await fetch(url);
  expect(segunda.status).toBe(503);
  expect((await segunda.json()).error).toBe('Hay demasiados paneles abiertos. Prueba en un momento.');
  control.abort();
  await vi.waitFor(() => expect(bus.suscriptores).toBe(0));
});
