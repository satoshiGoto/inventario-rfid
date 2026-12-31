import type pg from 'pg';

export const PRODUCTOS_DEMO = [
  { nombre: 'Yerba mate 1 kg', sku: 'YER-1KG', uidEtiqueta: '04A1B2C3', stock: 12 },
  { nombre: 'Galletitas de agua', sku: 'GAL-200', uidEtiqueta: '04B2C3D4', stock: 20 },
  { nombre: 'Gaseosa cola 2 L', sku: 'GAS-2L', uidEtiqueta: '04C3D4E5', stock: 8 },
  { nombre: 'Leche entera 1 L', sku: 'LEC-1L', uidEtiqueta: '04D4E5F6', stock: 15 },
  { nombre: 'Chipa 250 g', sku: 'CHI-250', uidEtiqueta: '04E5F607', stock: 6 },
  { nombre: 'Aceite de girasol 900 ml', sku: 'ACE-900', uidEtiqueta: '04F60718', stock: 1 },
] as const;

/** Vuelve la demo a su estado inicial: productos de ejemplo, sin movimientos, modo entrada. */
export async function reiniciarDemo(pool: pg.Pool): Promise<void> {
  const cliente = await pool.connect();
  try {
    await cliente.query('begin');
    await cliente.query('truncate productos, movimientos restart identity cascade');
    for (const p of PRODUCTOS_DEMO) {
      await cliente.query(
        'insert into productos (nombre, sku, uid_etiqueta, stock) values ($1, $2, $3, $4)',
        [p.nombre, p.sku, p.uidEtiqueta, p.stock],
      );
    }
    await cliente.query("update lector set modo = 'entrada' where id = 1");
    await cliente.query('commit');
  } catch (error) {
    await cliente.query('rollback');
    throw error;
  } finally {
    cliente.release();
  }
}

export async function sembrarSiVacio(pool: pg.Pool): Promise<boolean> {
  const { rows } = await pool.query<{ hay: boolean }>('select exists (select 1 from productos) as hay');
  if (rows[0]!.hay) return false;
  await reiniciarDemo(pool);
  return true;
}
