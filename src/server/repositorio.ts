import type { Consulta, Movimiento, Producto, TipoMovimiento } from './tipos.js';

export class ErrorDuplicado extends Error {
  constructor(public readonly campo: 'uidEtiqueta' | 'sku') {
    super(campo === 'uidEtiqueta' ? 'Esa etiqueta ya está asignada a otro producto' : 'Ese SKU ya existe');
    this.name = 'ErrorDuplicado';
  }
}

interface FilaProducto { id: number; nombre: string; sku: string; uid_etiqueta: string; stock: number }

export function aProducto(f: FilaProducto): Producto {
  return { id: f.id, nombre: f.nombre, sku: f.sku, uidEtiqueta: f.uid_etiqueta, stock: f.stock };
}

interface FilaMovimiento {
  id: number; producto_id: number | null; producto_nombre: string | null; uid_etiqueta: string;
  tipo: Movimiento['tipo']; resultado: Movimiento['resultado']; origen: Movimiento['origen']; creado_en: Date;
}

export function aMovimiento(f: FilaMovimiento): Movimiento {
  return {
    id: f.id,
    productoId: f.producto_id,
    productoNombre: f.producto_nombre,
    uidEtiqueta: f.uid_etiqueta,
    tipo: f.tipo,
    resultado: f.resultado,
    origen: f.origen,
    creadoEn: f.creado_en.toISOString(),
  };
}

const COLUMNAS_PRODUCTO = 'id, nombre, sku, uid_etiqueta, stock';

export async function listarProductos(db: Consulta): Promise<Producto[]> {
  const { rows } = await db.query<FilaProducto>(`select ${COLUMNAS_PRODUCTO} from productos order by nombre`);
  return rows.map(aProducto);
}

export async function crearProducto(
  db: Consulta,
  datos: { nombre: string; sku: string; uidEtiqueta: string },
): Promise<Producto> {
  try {
    const { rows } = await db.query<FilaProducto>(
      `insert into productos (nombre, sku, uid_etiqueta) values ($1, $2, $3) returning ${COLUMNAS_PRODUCTO}`,
      [datos.nombre, datos.sku, datos.uidEtiqueta],
    );
    return aProducto(rows[0]!);
  } catch (error) {
    const e = error as { code?: string; constraint?: string };
    if (e.code === '23505') {
      throw new ErrorDuplicado(e.constraint === 'productos_sku_key' ? 'sku' : 'uidEtiqueta');
    }
    throw error;
  }
}

export async function buscarPorUid(db: Consulta, uid: string): Promise<Producto | null> {
  const { rows } = await db.query<FilaProducto>(
    `select ${COLUMNAS_PRODUCTO} from productos where uid_etiqueta = $1`,
    [uid],
  );
  return rows[0] ? aProducto(rows[0]) : null;
}

export async function listarMovimientos(db: Consulta, limite = 50): Promise<Movimiento[]> {
  const { rows } = await db.query<FilaMovimiento>(
    `select m.id, m.producto_id, p.nombre as producto_nombre, m.uid_etiqueta, m.tipo, m.resultado, m.origen, m.creado_en
       from movimientos m left join productos p on p.id = m.producto_id
      order by m.creado_en desc, m.id desc
      limit $1`,
    [limite],
  );
  return rows.map(aMovimiento);
}

export async function obtenerModo(db: Consulta): Promise<TipoMovimiento> {
  const { rows } = await db.query<{ modo: TipoMovimiento }>('select modo from lector where id = 1');
  return rows[0]!.modo;
}

export async function cambiarModo(db: Consulta, modo: TipoMovimiento): Promise<void> {
  await db.query('update lector set modo = $1 where id = 1', [modo]);
}
