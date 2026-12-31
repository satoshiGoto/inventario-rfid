import type pg from 'pg';

export type TipoMovimiento = 'entrada' | 'salida';
export type Origen = 'lector' | 'simulador';
export type Resultado = 'entrada' | 'salida' | 'sin_stock' | 'etiqueta_nueva' | 'ignorada';
export type ResultadoMovimiento = 'ok' | 'sin_stock' | 'etiqueta_nueva';

export interface Producto {
  id: number;
  nombre: string;
  sku: string;
  uidEtiqueta: string;
  stock: number;
}

export interface Movimiento {
  id: number;
  productoId: number | null;
  productoNombre: string | null;
  uidEtiqueta: string;
  tipo: TipoMovimiento;
  resultado: ResultadoMovimiento;
  origen: Origen;
  creadoEn: string;
}

/** Sirve tanto para el pool como para un cliente dentro de una transacción. */
export type Consulta = Pick<pg.Pool, 'query'>;
