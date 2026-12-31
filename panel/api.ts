import type { ResultadoLectura } from '../src/server/lecturas.js';
import type { Movimiento, Producto, TipoMovimiento } from '../src/server/tipos.js';

async function pedir<T>(url: string, opciones: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    ...opciones,
    headers: opciones.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  const cuerpo = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((cuerpo as { error?: string }).error ?? `Error ${res.status}`);
  return cuerpo as T;
}

export const obtenerProductos = () => pedir<Producto[]>('/api/productos');
export const obtenerMovimientos = () => pedir<Movimiento[]>('/api/movimientos?limite=20');
export const obtenerModo = () => pedir<{ modo: TipoMovimiento }>('/api/lector/modo');

export const cambiarModo = (modo: TipoMovimiento) =>
  pedir<{ modo: TipoMovimiento }>('/api/lector/modo', { method: 'PUT', body: JSON.stringify({ modo }) });

export const simular = (uid: string) =>
  pedir<ResultadoLectura>('/api/simular', { method: 'POST', body: JSON.stringify({ uid }) });

export const crearProducto = (datos: { nombre: string; sku: string; uidEtiqueta: string }) =>
  pedir<Producto>('/api/productos', { method: 'POST', body: JSON.stringify(datos) });

export const reiniciarDemo = () => pedir<{ ok: true }>('/api/demo/reiniciar', { method: 'POST' });
