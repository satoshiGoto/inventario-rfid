import { VentanaLecturas } from '../src/server/ventana.js';

test('acepta la primera lectura e ignora la misma etiqueta dentro de la ventana', () => {
  const v = new VentanaLecturas(2000);
  expect(v.aceptar('A', 0)).toBe(true);
  expect(v.aceptar('A', 1999)).toBe(false);
  expect(v.aceptar('A', 2000)).toBe(true);
});

test('olvidar permite reintentar enseguida', () => {
  const v = new VentanaLecturas(2000);
  v.aceptar('A', 0);
  v.olvidar('A');
  expect(v.aceptar('A', 10)).toBe(true);
});

test('las etiquetas viejas se borran: el registro no crece sin fin', () => {
  const v = new VentanaLecturas(2000);
  for (let i = 0; i < 100; i++) v.aceptar(`X${i}`, 0);
  expect(v.tamano).toBe(100);
  v.aceptar('NUEVA', 5000);
  expect(v.tamano).toBe(1);
});
