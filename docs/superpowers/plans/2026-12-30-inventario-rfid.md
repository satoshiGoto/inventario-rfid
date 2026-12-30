# Inventario RFID con ESP32: plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Un servicio Node.js + TypeScript que recibe lecturas RFID (de un ESP32 o de un simulador), mantiene el stock en PostgreSQL y lo muestra en un panel web en tiempo real, publicado con demo.

**Architecture:** Un único proceso Fastify expone la API, un flujo Server-Sent Events y sirve el panel estático (Vite, TypeScript sin framework). Las reglas de una lectura viven en un módulo propio que usa transacciones de PostgreSQL. Un bus de eventos en memoria une las reglas con el flujo SSE. El firmware Arduino del ESP32 solo envía el UID por HTTPS.

**Tech Stack:** Node.js 26, TypeScript, Fastify 5, @fastify/static, @fastify/rate-limit, pg, Vite 8, Vitest, tsx, PostgreSQL 17 (Docker en local, Neon en producción), Render, Arduino (C++) con MFRC522.

**Spec:** `docs/superpowers/specs/2026-12-30-inventario-rfid-design.md`

## Global Constraints

- Todo el texto visible para el usuario va en español.
- Resultados de una lectura, exactamente: `entrada`, `salida`, `sin_stock`, `etiqueta_nueva`, `ignorada`.
- Tipos de movimiento: `entrada` | `salida`. Origen: `lector` | `simulador`.
- Lecturas repetidas de la misma etiqueta en menos de 2 segundos se ignoran (ventana de 2000 ms, por etiqueta).
- El stock nunca es negativo. Una salida con stock 0 da `sin_stock` y queda en el feed como intento fallido.
- `POST /api/lecturas` exige el encabezado `X-API-Key` igual a la variable `API_KEY`.
- `POST /api/simular` tiene un límite de 30 pedidos por minuto por IP. `POST /api/demo/reiniciar`, 5 por minuto.
- Sin login, sin varios depósitos, sin MQTT, sin alertas (no objetivos del spec).
- `config.h` del firmware nunca se sube a GitHub.
- Se pueden ejecutar los tests sin hardware y sin internet (solo Docker).

## Review Focus

- UID con otro formato (minúsculas, espacios o `:` entre bytes, como `04:a1:b2:c3`): se normaliza a mayúsculas sin separadores y cuenta como la misma etiqueta. Test en la Tarea 3.
- Dos salidas simultáneas del mismo producto con stock 1: una da `salida` y la otra `sin_stock`; el stock queda en 0, nunca en -1. Test en la Tarea 3.
- La ventana de 2 s es por etiqueta: dos etiquetas distintas leídas en el mismo segundo cuentan las dos. Test en la Tarea 3.
- Crear un producto con una etiqueta que ya está asignada: responde 409 con un mensaje claro y no crea nada. Test en la Tarea 4.
- Un panel que cierra la pestaña: su suscripción al flujo SSE se libera (sin fugas de memoria tras muchas visitas). Test en la Tarea 4.

---

## Estructura de archivos

```
inventario-rfid/
├── package.json, tsconfig.json, vite.config.ts, docker-compose.yml, .env.example, .gitignore, render.yaml, README.md
├── src/server/
│   ├── config.ts          variables de entorno
│   ├── db.ts              pool y migraciones
│   ├── migraciones/001_inicial.sql
│   ├── tipos.ts           tipos compartidos
│   ├── repositorio.ts     consultas SQL (productos, movimientos, modo)
│   ├── semilla.ts         datos de ejemplo y reinicio de la demo
│   ├── lecturas.ts        reglas de una lectura (transacción + ventana de 2 s)
│   ├── eventos.ts         bus de eventos en memoria
│   ├── app.ts             rutas Fastify
│   └── index.ts           arranque del servidor
├── panel/index.html, panel/main.ts, panel/api.ts, panel/estilos.css
├── firmware/inventario_rfid/inventario_rfid.ino, firmware/inventario_rfid/config.example.h
└── tests/ayuda.ts, tests/db.test.ts, tests/repositorio.test.ts, tests/lecturas.test.ts, tests/api.test.ts
```

Refinamiento respecto del spec: `movimientos` suma la columna `resultado` (`ok` | `sin_stock` | `etiqueta_nueva`). Así el feed muestra los intentos fallidos y las etiquetas nuevas que pide el spec, sin otra tabla.

---

### Task 1: Proyecto, base de datos y migraciones

**Files:**
- Create: `package.json`, `tsconfig.json`, `docker-compose.yml`, `.env.example`, `.gitignore`, `src/server/config.ts`, `src/server/db.ts`, `src/server/migraciones/001_inicial.sql`, `tests/ayuda.ts`
- Test: `tests/db.test.ts`

**Interfaces:**
- Produces:
  - `interface Config { databaseUrl: string; apiKey: string; port: number }` y `cargarConfig(env = process.env): Config` en `config.ts`. Lee `DATABASE_URL`, `API_KEY` y `PORT` (por defecto 3000). Lanza `Error` con el nombre de la variable si falta `DATABASE_URL` o `API_KEY`.
  - `crearPool(url: string): pg.Pool` y `migrar(pool: pg.Pool): Promise<void>` en `db.ts`. `migrar` aplica en orden los `.sql` de `migraciones/` que no estén en la tabla `migraciones_aplicadas(nombre text primary key, aplicada_en timestamptz default now())`. Es idempotente.
  - `prepararDbDePrueba(): Promise<pg.Pool>` en `tests/ayuda.ts`. Usa `DATABASE_URL_TEST` (por defecto `postgres://rfid:rfid@localhost:5433/rfid_test`), borra y recrea el esquema `public`, migra y devuelve el pool. `vaciar(pool)` hace `TRUNCATE productos, movimientos RESTART IDENTITY CASCADE` y vuelve el modo a `entrada`.

`package.json`: `"type": "module"`; scripts `dev` (`tsx watch src/server/index.ts` + `vite build --watch`, con `concurrently` o dos terminales indicadas en el README), `build` (`vite build && tsc -p tsconfig.json`), `start` (`node dist/server/index.js`), `test` (`vitest run`), `typecheck` (`tsc --noEmit`). Dependencias: fastify, @fastify/static, @fastify/rate-limit, pg. Dev: typescript, tsx, vite, vitest, @types/pg, @types/node. Vitest con `fileParallelism: false`, porque todos los tests usan la misma base.

`docker-compose.yml`: servicio `db` con `postgres:17`, usuario/clave/base `rfid`, puerto `5433:5432` (el 5432 ya lo usa el PostgreSQL 16 instalado en la Mac) y un script de inicio que crea también la base `rfid_test`.

`001_inicial.sql`:
- `productos(id serial pk, nombre text not null, sku text not null unique, uid_etiqueta text not null unique, stock integer not null default 0 check (stock >= 0), creado_en timestamptz not null default now())`
- `movimientos(id serial pk, producto_id integer null references productos(id) on delete cascade, uid_etiqueta text not null, tipo text not null check (tipo in ('entrada','salida')), resultado text not null check (resultado in ('ok','sin_stock','etiqueta_nueva')), origen text not null check (origen in ('lector','simulador')), creado_en timestamptz not null default now())` con un índice en `creado_en desc`.
- `lector(id integer pk check (id = 1), modo text not null check (modo in ('entrada','salida')))` con la fila `(1, 'entrada')`.

- [ ] **Step 1: Levantar PostgreSQL**

Run: `docker compose up -d db && sleep 3 && docker compose exec db psql -U rfid -c '\l'`
Expected: aparecen las bases `rfid` y `rfid_test`.

- [ ] **Step 2: Write the failing test** en `tests/db.test.ts`

```ts
test('migrar crea las tablas y el lector arranca en modo entrada', async () => {
  const pool = await prepararDbDePrueba();
  const { rows } = await pool.query("select modo from lector where id = 1");
  expect(rows).toEqual([{ modo: 'entrada' }]);
  await migrar(pool); // segunda vez: no falla
  await pool.end();
});

test('stock negativo viola la restricción', async () => {
  const pool = await prepararDbDePrueba();
  await expect(pool.query(
    "insert into productos (nombre, sku, uid_etiqueta, stock) values ('x','X1','AA',-1)"
  )).rejects.toThrow(/check/);
  await pool.end();
});

test('cargarConfig exige DATABASE_URL y API_KEY', () => {
  expect(() => cargarConfig({ API_KEY: 'k' })).toThrow(/DATABASE_URL/);
  expect(cargarConfig({ DATABASE_URL: 'postgres://x', API_KEY: 'k' }).port).toBe(3000);
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/db.test.ts`
Expected: FAIL (no existen `migrar`, `cargarConfig` ni `prepararDbDePrueba`).

- [ ] **Step 4: Implementar `config.ts`, `db.ts`, la migración y `tests/ayuda.ts`**

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/db.test.ts && npx tsc --noEmit`
Expected: 3 passed, sin errores de tipos.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "Proyecto base, PostgreSQL y migración inicial"
```

---

### Task 2: Repositorio y datos de ejemplo

**Files:**
- Create: `src/server/tipos.ts`, `src/server/repositorio.ts`, `src/server/semilla.ts`
- Test: `tests/repositorio.test.ts`

**Interfaces:**
- Consumes: `prepararDbDePrueba`, `vaciar` (Task 1).
- Produces, en `tipos.ts`:
  ```ts
  type TipoMovimiento = 'entrada' | 'salida';
  type Origen = 'lector' | 'simulador';
  type Resultado = 'entrada' | 'salida' | 'sin_stock' | 'etiqueta_nueva' | 'ignorada';
  interface Producto { id: number; nombre: string; sku: string; uidEtiqueta: string; stock: number }
  interface Movimiento { id: number; productoId: number | null; productoNombre: string | null; uidEtiqueta: string;
    tipo: TipoMovimiento; resultado: 'ok' | 'sin_stock' | 'etiqueta_nueva'; origen: Origen; creadoEn: string }
  type Consulta = Pick<pg.Pool, 'query'>; // vale para pool o cliente de transacción
  ```
- Produces, en `repositorio.ts` (todas reciben `db: Consulta` primero):
  - `listarProductos(db): Promise<Producto[]>` ordenados por nombre.
  - `crearProducto(db, datos: { nombre: string; sku: string; uidEtiqueta: string }): Promise<Producto>`. Si viola `unique` lanza `ErrorDuplicado` (clase exportada) con `campo: 'uidEtiqueta' | 'sku'`.
  - `buscarPorUid(db, uid: string): Promise<Producto | null>`
  - `listarMovimientos(db, limite = 50): Promise<Movimiento[]>`, más recientes primero, con el nombre del producto por join.
  - `obtenerModo(db): Promise<TipoMovimiento>` y `cambiarModo(db, modo: TipoMovimiento): Promise<void>`.
- Produces, en `semilla.ts`:
  - `PRODUCTOS_DEMO: ReadonlyArray<{ nombre; sku; uidEtiqueta; stock }>` con estos 6, exactos:
    | nombre | sku | uidEtiqueta | stock |
    |---|---|---|---|
    | Yerba mate 1 kg | YER-1KG | 04A1B2C3 | 12 |
    | Galletitas de agua | GAL-200 | 04B2C3D4 | 20 |
    | Gaseosa cola 2 L | GAS-2L | 04C3D4E5 | 8 |
    | Leche entera 1 L | LEC-1L | 04D4E5F6 | 15 |
    | Chipa 250 g | CHI-250 | 04E5F607 | 6 |
    | Aceite de girasol 900 ml | ACE-900 | 04F60718 | 1 |
  - `reiniciarDemo(pool: pg.Pool): Promise<void>`: en una transacción vacía productos y movimientos, inserta `PRODUCTOS_DEMO` y vuelve el modo a `entrada`.
  - `sembrarSiVacio(pool): Promise<boolean>`: llama a `reiniciarDemo` solo si no hay productos; devuelve si sembró.

- [ ] **Step 1: Write the failing tests** en `tests/repositorio.test.ts`

```ts
test('reiniciarDemo deja los 6 productos y el modo en entrada', async () => {
  await cambiarModo(pool, 'salida');
  await reiniciarDemo(pool);
  const productos = await listarProductos(pool);
  expect(productos).toHaveLength(6);
  expect(productos.find(p => p.sku === 'ACE-900')?.stock).toBe(1);
  expect(await obtenerModo(pool)).toBe('entrada');
});

test('crearProducto con una etiqueta ya asignada lanza ErrorDuplicado', async () => {
  await reiniciarDemo(pool);
  await expect(crearProducto(pool, { nombre: 'Otro', sku: 'OTR-1', uidEtiqueta: '04A1B2C3' }))
    .rejects.toMatchObject({ campo: 'uidEtiqueta' });
  expect(await listarProductos(pool)).toHaveLength(6);
});

test('sembrarSiVacio no pisa datos existentes', async () => {
  await reiniciarDemo(pool);
  await crearProducto(pool, { nombre: 'Extra', sku: 'EXT-1', uidEtiqueta: 'ABCD1234' });
  expect(await sembrarSiVacio(pool)).toBe(false);
  expect(await listarProductos(pool)).toHaveLength(7);
});
```

(`pool` sale de `prepararDbDePrueba()` en `beforeAll`, `vaciar(pool)` en `beforeEach` y `pool.end()` en `afterAll`.)

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/repositorio.test.ts`
Expected: FAIL (módulos inexistentes).

- [ ] **Step 3: Implementar `tipos.ts`, `repositorio.ts` y `semilla.ts`**

Detecta duplicados por el código de error `23505` de PostgreSQL y el nombre de la restricción (`productos_uid_etiqueta_key` o `productos_sku_key`).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/repositorio.test.ts && npx tsc --noEmit`
Expected: 3 passed.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "Repositorio de productos, movimientos y modo, con datos de ejemplo"
```

---

### Task 3: Reglas de una lectura

**Files:**
- Create: `src/server/lecturas.ts`
- Test: `tests/lecturas.test.ts`

**Interfaces:**
- Consumes: repositorio y tipos (Task 2).
- Produces:
  - `normalizarUid(uid: string): string`: quita espacios, `:` y `-`, y pasa a mayúsculas. Si el resultado no cumple `/^[0-9A-F]{4,20}$/` lanza `ErrorUidInvalido`.
  - `interface ResultadoLectura { resultado: Resultado; producto: Producto | null; movimiento: Movimiento | null }`
  - `crearProcesador(pool: pg.Pool, opciones?: { ahora?: () => number; ventanaMs?: number }): (uid: string, origen: Origen) => Promise<ResultadoLectura>`, con `ventanaMs` por defecto 2000.

Reglas (del spec):
1. Normalizar el UID.
2. Si la misma etiqueta se aceptó hace menos de `ventanaMs`, devolver `{ resultado: 'ignorada', producto: null, movimiento: null }` sin tocar la base. La marca de tiempo se guarda en un `Map<string, number>` por etiqueta, dentro del procesador.
3. En una transacción: leer el modo y buscar el producto por UID.
   - Sin producto: insertar movimiento con `resultado 'etiqueta_nueva'` y `producto_id null`. Devolver `etiqueta_nueva`.
   - Modo `entrada`: `update productos set stock = stock + 1 where id = $1 returning *`, movimiento `ok`. Devolver `entrada`.
   - Modo `salida`: `update productos set stock = stock - 1 where id = $1 and stock > 0 returning *`. Si no actualiza ninguna fila, movimiento `sin_stock` y devolver `sin_stock` con el producto sin cambios. Si actualiza, movimiento `ok` y devolver `salida`.

   El `and stock > 0` dentro del `update` es lo que impide el stock negativo con lecturas simultáneas. No leer el stock y decidir en JavaScript.

- [ ] **Step 1: Write the failing tests** en `tests/lecturas.test.ts`

```ts
// reloj falso: let t = 0; const procesar = crearProcesador(pool, { ahora: () => t });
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
  expect((await listarMovimientos(pool))[0].resultado).toBe('sin_stock');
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
  expect(() => normalizarUid('zz')).toThrow(ErrorUidInvalido);
});

test('dos salidas simultáneas con stock 1: una sale, la otra sin_stock', async () => {
  await cambiarModo(pool, 'salida');
  const p1 = crearProcesador(pool); const p2 = crearProcesador(pool);
  const resultados = (await Promise.all([p1('04F60718', 'lector'), p2('04F60718', 'simulador')]))
    .map(r => r.resultado).sort();
  expect(resultados).toEqual(['salida', 'sin_stock']);
  expect((await buscarPorUid(pool, '04F60718'))?.stock).toBe(0);
});
```

(`beforeEach`: `vaciar(pool)`, `reiniciarDemo(pool)`, `t = 0` y un procesador nuevo.)

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/lecturas.test.ts`
Expected: FAIL (`crearProcesador` no existe).

- [ ] **Step 3: Implementar `lecturas.ts`** según las reglas de arriba, con `pool.connect()`, `begin` / `commit` / `rollback` y `release()` en un `finally`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/lecturas.test.ts && npx tsc --noEmit`
Expected: 7 passed.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "Reglas de lectura: entrada, salida, sin stock, etiqueta nueva y ventana de 2 s"
```

---

### Task 4: Bus de eventos y API HTTP

**Files:**
- Create: `src/server/eventos.ts`, `src/server/app.ts`
- Test: `tests/api.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces, en `eventos.ts`:
  ```ts
  type Evento =
    | { tipo: 'lectura'; datos: ResultadoLectura }
    | { tipo: 'producto'; datos: Producto }
    | { tipo: 'modo'; datos: { modo: TipoMovimiento } }
    | { tipo: 'reinicio'; datos: Record<string, never> };
  class BusEventos { emitir(e: Evento): void; suscribir(fn: (e: Evento) => void): () => void; get suscriptores(): number }
  ```
- Produces, en `app.ts`: `construirApp(deps: { pool: pg.Pool; config: Config; bus: BusEventos; procesador?: ReturnType<typeof crearProcesador>; rutaPanel?: string }): Promise<FastifyInstance>`. `rutaPanel` es la carpeta del panel compilado; si existe, se sirve en `/` con @fastify/static.

Rutas (JSON; validación con esquemas de Fastify):

| Método y ruta | Cuerpo | Respuesta |
|---|---|---|
| `GET /api/salud` | — | `200 { ok: true }` tras un `select 1` |
| `POST /api/lecturas` | `{ uid: string }` (1–40 caracteres) | `200 ResultadoLectura`; `401 { error: 'API key inválida' }` sin `X-API-Key` correcta; `400` si el UID es inválido |
| `POST /api/simular` | `{ uid: string }` | igual que lecturas, con origen `simulador` y sin API key; límite 30/min por IP (`429`) |
| `GET /api/productos` | — | `200 Producto[]` |
| `POST /api/productos` | `{ nombre (1–60), sku (1–30), uidEtiqueta }` | `201 Producto` y emite `producto`; `409 { error: 'Esa etiqueta ya está asignada a otro producto' }` o `'Ese SKU ya existe'` |
| `GET /api/movimientos?limite=` | — | `200 Movimiento[]`; `limite` entre 1 y 200, por defecto 50 |
| `GET /api/lector/modo` | — | `200 { modo }` |
| `PUT /api/lector/modo` | `{ modo: 'entrada' \| 'salida' }` | `200 { modo }` y emite `modo` |
| `POST /api/demo/reiniciar` | — | `200 { ok: true }` y emite `reinicio`; límite 5/min |
| `GET /api/eventos` | — | `text/event-stream` |

Toda lectura procesada (excepto `ignorada`) emite `lectura`. `uidEtiqueta` de `POST /api/productos` se normaliza con `normalizarUid`.

SSE: encabezados `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`. Cada evento se escribe como `event: <tipo>\ndata: <json>\n\n`. Un comentario `: ping\n\n` cada 25 s mantiene viva la conexión en Render. Al cerrarse la conexión (`request.raw.on('close')`) se desuscribe del bus y se limpia el intervalo.

- [ ] **Step 1: Write the failing tests** en `tests/api.test.ts` (con `app.inject`, salvo SSE)

```ts
test('POST /api/lecturas sin API key responde 401', async () => {
  const r = await app.inject({ method: 'POST', url: '/api/lecturas', payload: { uid: '04A1B2C3' } });
  expect(r.statusCode).toBe(401);
});

test('POST /api/lecturas con API key procesa y emite lectura', async () => {
  const eventos: Evento[] = []; bus.suscribir(e => eventos.push(e));
  const r = await app.inject({ method: 'POST', url: '/api/lecturas',
    headers: { 'x-api-key': 'clave-test' }, payload: { uid: '04a1b2c3' } });
  expect(r.json()).toMatchObject({ resultado: 'entrada', producto: { stock: 13 } });
  expect(eventos.map(e => e.tipo)).toEqual(['lectura']);
});

test('POST /api/productos con etiqueta repetida responde 409 con mensaje', async () => {
  const r = await app.inject({ method: 'POST', url: '/api/productos',
    payload: { nombre: 'Otro', sku: 'OTR-1', uidEtiqueta: '04A1B2C3' } });
  expect(r.statusCode).toBe(409);
  expect(r.json().error).toBe('Esa etiqueta ya está asignada a otro producto');
});

test('PUT /api/lector/modo cambia el modo y rechaza valores inválidos', async () => {
  expect((await app.inject({ method: 'PUT', url: '/api/lector/modo', payload: { modo: 'salida' } })).json())
    .toEqual({ modo: 'salida' });
  expect((await app.inject({ method: 'PUT', url: '/api/lector/modo', payload: { modo: 'otro' } })).statusCode)
    .toBe(400);
});

test('/api/simular corta en el pedido 31 del minuto', async () => {
  const codigos = [];
  for (let i = 0; i < 31; i++)
    codigos.push((await app.inject({ method: 'POST', url: '/api/simular', payload: { uid: `AB${1000 + i}` } })).statusCode);
  expect(codigos.slice(0, 30).every(c => c === 200)).toBe(true);
  expect(codigos[30]).toBe(429);
});

test('/api/eventos envía eventos y libera la suscripción al cerrar', async () => {
  await app.listen({ port: 0 });
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/eventos`;
  const control = new AbortController();
  const res = await fetch(url, { signal: control.signal });
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  await vi.waitFor(() => expect(bus.suscriptores).toBe(1));
  bus.emitir({ tipo: 'modo', datos: { modo: 'salida' } });
  const { value } = await res.body!.getReader().read();
  expect(new TextDecoder().decode(value)).toContain('event: modo');
  control.abort();
  await vi.waitFor(() => expect(bus.suscriptores).toBe(0));
});
```

(`beforeEach`: base vaciada y sembrada, `bus = new BusEventos()`, `app = await construirApp({ pool, bus, config: { databaseUrl: '', apiKey: 'clave-test', port: 0 } })`. `afterEach`: `app.close()`.)

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/api.test.ts`
Expected: FAIL (`construirApp` no existe).

- [ ] **Step 3: Implementar `eventos.ts` y `app.ts`**

Los límites se registran por ruta con `config: { rateLimit: { max, timeWindow: '1 minute' } }` y `global: false` en el plugin. Los `ErrorUidInvalido` se convierten en `400 { error: 'UID inválido' }` y los `ErrorDuplicado` en `409` con los mensajes de la tabla.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run && npx tsc --noEmit`
Expected: todos los tests de las Tasks 1–4 pasan.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "API HTTP con autenticación del lector, simulador limitado y eventos en tiempo real"
```

---

### Task 5: Arranque del servidor y panel web

**Files:**
- Create: `src/server/index.ts`, `vite.config.ts`, `panel/index.html`, `panel/main.ts`, `panel/api.ts`, `panel/estilos.css`, `.env.example` (completar)

**Interfaces:**
- Consumes: `cargarConfig`, `crearPool`, `migrar`, `sembrarSiVacio`, `BusEventos`, `crearProcesador`, `construirApp` y los tipos de `tipos.ts` (el panel importa solo tipos).
- Produces: `npm run build` deja el panel en `dist/panel` y el servidor en `dist/server`. `npm start` sirve los dos en `PORT`.

`index.ts`: carga la configuración, crea el pool, migra, siembra si está vacío, construye la app con `rutaPanel` = `dist/panel` (resuelta relativa al archivo) y escucha en `0.0.0.0:PORT`. Ante `SIGTERM`, cierra la app y el pool.

`vite.config.ts`: `root: 'panel'`, `build.outDir: '../dist/panel'`, `emptyOutDir: true`. En desarrollo, proxy de `/api` a `http://localhost:3000`.

Panel (spec, sección Panel). Estilo coherente con el portafolio: fondo `#f4f6f4`, texto `#1b1f24`, acento verde `#1f6b4e`, resaltado `#e0a800`, fuente Archivo (`@fontsource-variable/archivo`).
- Cabecera: "Inventario RFID" e indicador de conexión: "En vivo", "Reconectando…" o "Despertando el servidor…" (mientras la primera carga de `/api/productos` tarda más de 2 s).
- Selector de modo con dos botones: "Entrada" y "Salida". El activo usa `aria-pressed="true"`.
- Tabla de stock: Producto, SKU, Stock. La fila que cambia se resalta 1,2 s con `#e0a800` (sin animación si `prefers-reduced-motion`). Stock 0 en gris con el texto "Sin stock".
- Feed de los últimos 20 movimientos: hora (HH:MM:SS), producto o "Etiqueta nueva", "+1" o "−1" o "Sin stock" y origen ("Lector" o "Simulador").
- Simulador: un botón "Acercar <nombre>" por producto y uno "Etiqueta desconocida" que envía un UID aleatorio de 8 caracteres hexadecimales.
- Aviso de etiqueta nueva: al recibir `etiqueta_nueva`, un formulario con el UID ya cargado, nombre y SKU, y el botón "Crear producto". Los errores 409 se muestran tal cual llegan.
- "Reiniciar demo" pide confirmación. El evento `reinicio` recarga productos, movimientos y modo.
- `EventSource('/api/eventos')`. Al reconectar, vuelve a pedir el estado completo.
- Un `429` en el simulador muestra "Demasiadas lecturas seguidas. Espera un minuto."

`panel/api.ts`: funciones `obtenerProductos()`, `obtenerMovimientos()`, `obtenerModo()`, `cambiarModo(modo)`, `simular(uid)`, `crearProducto(datos)` y `reiniciarDemo()`. Lanzan un `Error` con el `error` del cuerpo cuando la respuesta no es 2xx.

- [ ] **Step 1: Implementar `index.ts`, `vite.config.ts` y el panel**

- [ ] **Step 2: Compilar**

Run: `npm run build && npx tsc --noEmit`
Expected: existen `dist/panel/index.html` y `dist/server/index.js`, sin errores.

- [ ] **Step 3: Probarlo de punta a punta en local**

Run: `cp .env.example .env` (con `DATABASE_URL=postgres://rfid:rfid@localhost:5433/rfid` y `API_KEY=clave-local`), después `node --env-file=.env dist/server/index.js &`, `curl -s localhost:3000/api/salud` y `curl -s -X POST localhost:3000/api/lecturas -H 'x-api-key: clave-local' -H 'content-type: application/json' -d '{"uid":"04A1B2C3"}'`
Expected: `{"ok":true}` y luego `"resultado":"entrada"` con `"stock":13`.

- [ ] **Step 4: Revisar el panel visualmente**

Capturar con Chrome headless `http://localhost:3000/` a 1440 px y a 390 px (dentro de un iframe de 390 px), antes y después de tocar "Acercar Yerba mate 1 kg". Comprobar: el stock sube, aparece en el feed y no hay desbordes en el celular.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "Servidor de producción y panel en tiempo real con simulador"
```

---

### Task 6: Firmware del ESP32

**Files:**
- Create: `firmware/inventario_rfid/inventario_rfid.ino`, `firmware/inventario_rfid/config.example.h`
- Modify: `.gitignore` (agregar `firmware/inventario_rfid/config.h`)

**Interfaces:**
- Consumes: `POST /api/lecturas` (Task 4): cuerpo `{"uid":"<HEX>"}`, encabezado `X-API-Key` y respuesta con el campo `resultado`.
- Produces: `config.example.h` con `WIFI_SSID`, `WIFI_PASSWORD`, `API_URL` (por ejemplo `https://inventario-rfid.onrender.com/api/lecturas`) y `API_KEY`.

Comportamiento:
- Librerías: `WiFi.h`, `HTTPClient.h`, `WiFiClientSecure.h`, `SPI.h` y `MFRC522.h` (instalar "MFRC522" de GithubCommunity desde el gestor de librerías).
- Pines del RC522 (SPI del ESP32): SDA/SS → GPIO 5, SCK → 18, MOSI → 23, MISO → 19, RST → 22, 3.3V → 3V3, GND → GND. **Nunca a 5 V.**
- `setup`: conecta al WiFi (reintenta cada 500 ms y muestra los puntos por el monitor serie a 115200) e inicia el RC522.
- `loop`: si hay tarjeta nueva, arma el UID en hexadecimal en mayúsculas, hace el POST y libera la tarjeta (`PICC_HaltA`). Con `WiFiClientSecure::setInsecure()`, porque es una demo; se documenta como limitación.
- LED integrado (GPIO 2): un parpadeo largo si `resultado` es `entrada` o `salida`; tres cortos si es `sin_stock`, `etiqueta_nueva` o hay error HTTP. Imprime cada resultado por el monitor serie.
- Si se cae el WiFi, reconecta antes del siguiente envío.

- [ ] **Step 1: Escribir el sketch y `config.example.h`**

- [ ] **Step 2: Verificar que compila (opcional, requiere instalar herramientas)**

Run: `brew install arduino-cli && arduino-cli core install esp32:esp32 && arduino-cli lib install MFRC522 && cp firmware/inventario_rfid/config.example.h firmware/inventario_rfid/config.h && arduino-cli compile --fqbn esp32:esp32:esp32 firmware/inventario_rfid`
Expected: "Sketch uses … bytes". Después borrar `config.h`. Si se decide no instalar el núcleo ESP32 (unos cientos de MB), revisar el sketch a mano contra esta lista y dejarlo anotado.

- [ ] **Step 3: Comprobar que `config.h` está ignorado**

Run: `touch firmware/inventario_rfid/config.h && git status --short firmware && rm firmware/inventario_rfid/config.h`
Expected: no aparece `config.h`.

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "Firmware del ESP32 con lector RC522"
```

---

### Task 7: README, publicación en GitHub y despliegue

**Files:**
- Create: `README.md`, `render.yaml`

`README.md` (en español): qué es y para qué; la demo en vivo; el diagrama de flujo del spec; cómo correrlo en local (Docker, `.env`, `npm run dev`, `npm test`); la API en una tabla; el hardware con la lista de compras y la tabla de pines; cómo cargar el firmware con el Arduino IDE paso a paso; decisiones técnicas (HTTP en lugar de MQTT y por qué; SSE en lugar de WebSockets; la ventana de 2 s; el stock que no puede ser negativo); limitaciones (RC522 vs UHF, `setInsecure`, el arranque en frío de Render) y próximos pasos (MQTT, lectores UHF, alertas de stock bajo, login).

`render.yaml`: un `web` service de Node, `buildCommand: npm ci && npm run build`, `startCommand: npm start`, `healthCheckPath: /api/salud`, plan `free`, y variables `DATABASE_URL` y `API_KEY` con `sync: false`.

- [ ] **Step 1: Escribir `README.md` y `render.yaml`. Correr `npm test` y `npm run build`**

Expected: todo pasa.

- [ ] **Step 2: Crear el repositorio público y subirlo**

Run: `gh repo create satoshiGoto/inventario-rfid --public --source=. --remote=origin --push --description "Inventario RFID en tiempo real: ESP32 + RC522, Node.js/TypeScript, PostgreSQL"`
Expected: la rama `main` publicada.

- [ ] **Step 3: Base de datos en Neon (requiere a Satoshi)**

Satoshi crea un proyecto gratuito en neon.tech (puede entrar con GitHub) y copia la cadena de conexión.

- [ ] **Step 4: Servicio en Render (requiere a Satoshi)**

Satoshi entra a render.com con GitHub y crea el servicio desde `render.yaml` ("New → Blueprint"). Carga `DATABASE_URL` (de Neon) y `API_KEY` (una cadena aleatoria de `openssl rand -hex 16`).

- [ ] **Step 5: Verificar la demo pública**

Run: `curl -s https://<servicio>.onrender.com/api/salud` y una lectura simulada con `curl -X POST .../api/simular -d '{"uid":"04A1B2C3"}' -H 'content-type: application/json'`
Expected: `{"ok":true}` y `"resultado":"entrada"`. Captura del panel en vivo con Chrome headless.

- [ ] **Step 6: Commit y push** con la URL de la demo en el README

---

### Task 8: Portafolio y CV

**Files:**
- Modify: `/Users/satoshi/proyectos/portafolio/src/data/proyectos.ts` (proyecto nuevo, primero en la lista)
- Modify: `/Users/satoshi/proyectos/portafolio/src/data/proyectos.ts` (interfaz `Proyecto`: campos opcionales `demo?: string` y `repo?: string`)
- Modify: `/Users/satoshi/proyectos/portafolio/src/pages/proyectos/[slug].astro` (botones "Probar la demo" y "Ver el código" cuando existan)
- Modify: `/tmp/cvbuild/build2.js` (generador del CV; su copia está en `Curriculum Español/.cv_v2_build.js`)

Proyecto `inventario-rfid`: nombre "Inventario RFID con ESP32", donde "Proyecto propio", año 2026, rol "Autor". Tecnologías: ESP32, RC522, TypeScript, Node.js, Fastify, PostgreSQL, Server-Sent Events. Flujo: `['Etiqueta RFID', 'ESP32 + RC522', 'API en Node.js', 'PostgreSQL', 'Panel en tiempo real']`. Problema y solución redactados a partir del spec.

CV: agregar una línea en el perfil o una viñeta "Proyecto propio: inventario RFID en tiempo real (ESP32, TypeScript, PostgreSQL) – satoshigoto.vercel.app" donde entre sin pasar de una página. Si no entra, recortar otra línea y avisar cuál.

- [ ] **Step 1: Agregar el proyecto y los botones al portafolio. Correr `npx astro build`**

Expected: aparece `/proyectos/inventario-rfid/index.html`.

- [ ] **Step 2: Capturar la página nueva con Chrome headless y revisarla**

- [ ] **Step 3: Commit y push del portafolio, y verificar que se publicó**

Run: `curl -s https://satoshigoto.vercel.app/proyectos/inventario-rfid/ | grep -c "Inventario RFID"`
Expected: un número mayor que 0.

- [ ] **Step 4: Regenerar el CV, comprobar que tiene una página y copiarlo a `Curriculum Español/CV_Satoshi_Goto.pdf` y `.docx` y a `portafolio/public/cv/`**
