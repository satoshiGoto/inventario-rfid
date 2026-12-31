import type { ResultadoLectura } from './lecturas.js';
import type { Producto, TipoMovimiento } from './tipos.js';

export type Evento =
  | { tipo: 'lectura'; datos: ResultadoLectura }
  | { tipo: 'producto'; datos: Producto }
  | { tipo: 'modo'; datos: { modo: TipoMovimiento } }
  | { tipo: 'reinicio'; datos: Record<string, never> };

type Oyente = (evento: Evento) => void;

/** Une las reglas de negocio con los paneles conectados por Server-Sent Events. */
export class BusEventos {
  private readonly oyentes = new Set<Oyente>();

  emitir(evento: Evento): void {
    for (const oyente of this.oyentes) oyente(evento);
  }

  suscribir(oyente: Oyente): () => void {
    this.oyentes.add(oyente);
    return () => { this.oyentes.delete(oyente); };
  }

  get suscriptores(): number {
    return this.oyentes.size;
  }
}
