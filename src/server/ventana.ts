/**
 * Evita contar dos veces la misma etiqueta si queda apoyada en el lector.
 * Recuerda la última lectura aceptada de cada etiqueta y borra las que ya salieron
 * de la ventana, para que el registro no crezca sin fin.
 */
export class VentanaLecturas {
  private readonly ultimas = new Map<string, number>();

  constructor(private readonly ventanaMs: number) {}

  aceptar(uid: string, ahora: number): boolean {
    for (const [otra, momento] of this.ultimas) {
      if (ahora - momento >= this.ventanaMs) this.ultimas.delete(otra);
    }
    if (this.ultimas.has(uid)) return false;
    this.ultimas.set(uid, ahora);
    return true;
  }

  olvidar(uid: string): void {
    this.ultimas.delete(uid);
  }

  get tamano(): number {
    return this.ultimas.size;
  }
}
