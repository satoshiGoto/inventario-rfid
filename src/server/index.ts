import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { construirApp } from './app.js';
import { cargarConfig } from './config.js';
import { crearPool, migrar } from './db.js';
import { BusEventos } from './eventos.js';
import { sembrarSiVacio } from './semilla.js';

const config = cargarConfig();
const pool = crearPool(config.databaseUrl);
await migrar(pool);
if (await sembrarSiVacio(pool)) console.log('Base vacía: se cargaron los productos de ejemplo.');

// Vale tanto para src/server (desarrollo) como para dist/server (producción).
const rutaPanel = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist/panel');
const app = await construirApp({ pool, config, bus: new BusEventos(), rutaPanel });

await app.listen({ port: config.port, host: '0.0.0.0' });
console.log(`Inventario RFID escuchando en http://localhost:${config.port}`);

async function apagar() {
  await app.close();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', apagar);
process.on('SIGINT', apagar);
