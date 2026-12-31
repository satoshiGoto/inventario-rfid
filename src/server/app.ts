import { existsSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import type pg from 'pg';
import type { Config } from './config.js';
import type { BusEventos } from './eventos.js';
import { crearProcesador, ErrorUidInvalido, normalizarUid } from './lecturas.js';
import {
  cambiarModo, crearProducto, ErrorDuplicado, listarMovimientos, listarProductos, obtenerModo,
} from './repositorio.js';
import { reiniciarDemo } from './semilla.js';
import type { Origen, TipoMovimiento } from './tipos.js';

interface Dependencias {
  pool: pg.Pool;
  config: Config;
  bus: BusEventos;
  procesador?: ReturnType<typeof crearProcesador>;
  rutaPanel?: string;
  /** Tope de paneles conectados a la vez (por defecto 200). */
  maxConexionesSse?: number;
}

const MAX_PRODUCTOS = 50;

const MENSAJES_LIMITE: Record<string, string> = {
  '/api/simular': 'Demasiadas lecturas seguidas. Espera un minuto.',
  '/api/demo/reiniciar': 'Demasiados reinicios seguidos. Espera un minuto.',
  '/api/productos': 'Demasiados productos creados seguidos. Espera un minuto.',
  '/api/lector/modo': 'Demasiados cambios de modo seguidos. Espera un minuto.',
};

const cuerpoUid = {
  type: 'object',
  required: ['uid'],
  properties: { uid: { type: 'string', minLength: 1, maxLength: 40 } },
} as const;

function claveValida(recibida: unknown, esperada: string): boolean {
  if (typeof recibida !== 'string') return false;
  const a = Buffer.from(recibida);
  const b = Buffer.from(esperada);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function construirApp(deps: Dependencias): Promise<FastifyInstance> {
  const { pool, config, bus } = deps;
  const procesar = deps.procesador ?? crearProcesador(pool);
  // Con trustProxy, request.ip es la IP real del visitante y no la del proxy de Render,
  // así cada visitante tiene su propio cupo en los límites por minuto.
  const app = Fastify({
    logger: process.env.NODE_ENV === 'production',
    // Confía solo en los últimos N saltos: el X-Forwarded-For que inventa el cliente queda afuera.
    trustProxy: (_direccion: string, salto: number) => salto < config.trustProxy,
  });
  const conexionesSse = new Set<ServerResponse>();

  await app.register(rateLimit, { global: false });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ErrorUidInvalido) return reply.code(400).send({ error: 'UID inválido' });
    if (error instanceof ErrorDuplicado) return reply.code(409).send({ error: error.message });
    const e = error as { statusCode?: number; validation?: unknown; message: string };
    if (e.statusCode === 429) {
      const mensaje = MENSAJES_LIMITE[request.routeOptions.url ?? ''] ?? 'Demasiados pedidos seguidos. Espera un minuto.';
      return reply.code(429).send({ error: mensaje });
    }
    if (e.validation) return reply.code(400).send({ error: `Datos inválidos: ${e.message}` });
    app.log.error(error);
    return reply.code(500).send({ error: 'Error interno del servidor' });
  });

  async function leer(uid: string, origen: Origen) {
    const resultado = await procesar(uid, origen);
    if (resultado.resultado !== 'ignorada') bus.emitir({ tipo: 'lectura', datos: resultado });
    return resultado;
  }

  app.get('/api/salud', async () => {
    await pool.query('select 1');
    return { ok: true };
  });

  app.post<{ Body: { uid: string } }>('/api/lecturas', { schema: { body: cuerpoUid } }, async (request, reply) => {
    if (!claveValida(request.headers['x-api-key'], config.apiKey)) {
      return reply.code(401).send({ error: 'API key inválida' });
    }
    return leer(request.body.uid, 'lector');
  });

  app.post<{ Body: { uid: string } }>(
    '/api/simular',
    { schema: { body: cuerpoUid }, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request) => leer(request.body.uid, 'simulador'),
  );

  app.get('/api/productos', async () => listarProductos(pool));

  app.post<{ Body: { nombre: string; sku: string; uidEtiqueta: string } }>('/api/productos', {
    schema: {
      body: {
        type: 'object',
        required: ['nombre', 'sku', 'uidEtiqueta'],
        properties: {
          nombre: { type: 'string', minLength: 1, maxLength: 60 },
          sku: { type: 'string', minLength: 1, maxLength: 30 },
          uidEtiqueta: { type: 'string', minLength: 1, maxLength: 40 },
        },
      },
    },
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const { rows } = await pool.query<{ total: number }>('select count(*)::int as total from productos');
    if (rows[0]!.total >= MAX_PRODUCTOS) {
      return reply.code(409).send({ error: `La demo ya tiene ${MAX_PRODUCTOS} productos. Reiníciala para crear otros.` });
    }
    const { nombre, sku, uidEtiqueta } = request.body;
    const producto = await crearProducto(pool, {
      nombre: nombre.trim(), sku: sku.trim().toUpperCase(), uidEtiqueta: normalizarUid(uidEtiqueta),
    });
    bus.emitir({ tipo: 'producto', datos: producto });
    return reply.code(201).send(producto);
  });

  app.get<{ Querystring: { limite?: number } }>('/api/movimientos', {
    schema: {
      querystring: { type: 'object', properties: { limite: { type: 'integer', minimum: 1, maximum: 200 } } },
    },
  }, async (request) => listarMovimientos(pool, request.query.limite ?? 50));

  app.get('/api/lector/modo', async () => ({ modo: await obtenerModo(pool) }));

  app.put<{ Body: { modo: TipoMovimiento } }>('/api/lector/modo', {
    schema: {
      body: { type: 'object', required: ['modo'], properties: { modo: { type: 'string', enum: ['entrada', 'salida'] } } },
    },
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (request) => {
    await cambiarModo(pool, request.body.modo);
    bus.emitir({ tipo: 'modo', datos: { modo: request.body.modo } });
    return { modo: request.body.modo };
  });

  app.post('/api/demo/reiniciar', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async () => {
    await reiniciarDemo(pool);
    bus.emitir({ tipo: 'reinicio', datos: {} });
    return { ok: true };
  });

  const maxConexionesSse = deps.maxConexionesSse ?? 200;

  app.get('/api/eventos', (request, reply) => {
    if (conexionesSse.size >= maxConexionesSse) {
      return reply.code(503).send({ error: 'Hay demasiados paneles abiertos. Prueba en un momento.' });
    }
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': conectado\n\n');
    conexionesSse.add(res);

    const desuscribir = bus.suscribir((evento) => {
      res.write(`event: ${evento.tipo}\ndata: ${JSON.stringify(evento.datos)}\n\n`);
    });
    // Un comentario cada 25 s evita que Render corte la conexión por inactividad.
    const latido = setInterval(() => res.write(': ping\n\n'), 25_000);

    request.raw.on('close', () => {
      clearInterval(latido);
      desuscribir();
      conexionesSse.delete(res);
    });
  });

  // preClose corre antes de que el servidor deje de aceptar conexiones: si cerráramos
  // las conexiones SSE en onClose, close() esperaría para siempre a los paneles abiertos.
  app.addHook('preClose', async () => {
    for (const res of conexionesSse) res.end();
  });

  if (deps.rutaPanel && existsSync(deps.rutaPanel)) {
    await app.register(fastifyStatic, { root: deps.rutaPanel, prefix: '/' });
  }

  return app;
}
