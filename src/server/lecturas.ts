import type pg from 'pg';
import { aMovimiento, aProducto, buscarPorUid, obtenerModo } from './repositorio.js';
import type { Consulta, Movimiento, Origen, Producto, Resultado, ResultadoMovimiento, TipoMovimiento } from './tipos.js';

export class ErrorUidInvalido extends Error {
  constructor(uid: string) {
    super(`UID inválido: ${uid}`);
    this.name = 'ErrorUidInvalido';
  }
}

/** Acepta "04:a1:b2:c3", "04 A1 B2 C3" o "04a1b2c3" y devuelve "04A1B2C3". */
export function normalizarUid(uid: string): string {
  const limpio = uid.replace(/[\s:-]/g, '').toUpperCase();
  if (!/^[0-9A-F]{4,20}$/.test(limpio)) throw new ErrorUidInvalido(uid);
  return limpio;
}

export interface ResultadoLectura {
  resultado: Resultado;
  producto: Producto | null;
  movimiento: Movimiento | null;
}

const IGNORADA: ResultadoLectura = { resultado: 'ignorada', producto: null, movimiento: null };

async function registrarMovimiento(
  db: Consulta,
  datos: { productoId: number | null; uid: string; tipo: TipoMovimiento; resultado: ResultadoMovimiento; origen: Origen },
  productoNombre: string | null,
): Promise<Movimiento> {
  const { rows } = await db.query(
    `insert into movimientos (producto_id, uid_etiqueta, tipo, resultado, origen)
     values ($1, $2, $3, $4, $5)
     returning id, producto_id, uid_etiqueta, tipo, resultado, origen, creado_en`,
    [datos.productoId, datos.uid, datos.tipo, datos.resultado, datos.origen],
  );
  return aMovimiento({ ...rows[0], producto_nombre: productoNombre });
}

async function aplicarLectura(db: Consulta, uid: string, origen: Origen): Promise<ResultadoLectura> {
  const modo = await obtenerModo(db);
  const producto = await buscarPorUid(db, uid);

  if (!producto) {
    const movimiento = await registrarMovimiento(
      db, { productoId: null, uid, tipo: modo, resultado: 'etiqueta_nueva', origen }, null,
    );
    return { resultado: 'etiqueta_nueva', producto: null, movimiento };
  }

  // La condición "stock > 0" va dentro del UPDATE: así dos salidas simultáneas
  // nunca dejan el stock en negativo (la segunda no encuentra fila que actualizar).
  const sql = modo === 'entrada'
    ? 'update productos set stock = stock + 1 where id = $1 returning id, nombre, sku, uid_etiqueta, stock'
    : 'update productos set stock = stock - 1 where id = $1 and stock > 0 returning id, nombre, sku, uid_etiqueta, stock';
  const { rows } = await db.query(sql, [producto.id]);

  if (rows.length === 0) {
    const actual = (await buscarPorUid(db, uid)) ?? producto;
    const movimiento = await registrarMovimiento(
      db, { productoId: producto.id, uid, tipo: 'salida', resultado: 'sin_stock', origen }, producto.nombre,
    );
    return { resultado: 'sin_stock', producto: actual, movimiento };
  }

  const actualizado = aProducto(rows[0]);
  const movimiento = await registrarMovimiento(
    db, { productoId: producto.id, uid, tipo: modo, resultado: 'ok', origen }, producto.nombre,
  );
  return { resultado: modo, producto: actualizado, movimiento };
}

export function crearProcesador(
  pool: pg.Pool,
  opciones: { ahora?: () => number; ventanaMs?: number } = {},
): (uid: string, origen: Origen) => Promise<ResultadoLectura> {
  const ahora = opciones.ahora ?? Date.now;
  const ventanaMs = opciones.ventanaMs ?? 2000;
  const ultimaLectura = new Map<string, number>();

  return async (uidCrudo, origen) => {
    const uid = normalizarUid(uidCrudo);
    const momento = ahora();
    const anterior = ultimaLectura.get(uid);
    if (anterior !== undefined && momento - anterior < ventanaMs) return IGNORADA;
    ultimaLectura.set(uid, momento);

    const cliente = await pool.connect();
    try {
      await cliente.query('begin');
      const resultado = await aplicarLectura(cliente, uid, origen);
      await cliente.query('commit');
      return resultado;
    } catch (error) {
      await cliente.query('rollback');
      ultimaLectura.delete(uid); // una lectura que falló no debe bloquear el reintento
      throw error;
    } finally {
      cliente.release();
    }
  };
}
