import '@fontsource-variable/archivo/wdth.css';
import './estilos.css';
import * as api from './api.js';
import type { ResultadoLectura } from '../src/server/lecturas.js';
import type { Movimiento, Producto, TipoMovimiento } from '../src/server/tipos.js';

const MAX_FEED = 20;
const productos = new Map<number, Producto>();
let movimientos: Movimiento[] = [];
let modo: TipoMovimiento = 'entrada';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const conexion = $('conexion');
const tablaStock = $('tabla-stock');
const feed = $('feed');
const feedVacio = $('feed-vacio');
const botonesSim = $('botones-sim');
const errorSim = $('error-sim');
const panelNueva = $('etiqueta-nueva');
const formNueva = $<HTMLFormElement>('form-nueva');
const errorNueva = $('error-nueva');

function estadoConexion(estado: 'conectando' | 'despertando' | 'en-vivo' | 'reconectando') {
  const textos = {
    conectando: 'Conectando…',
    despertando: 'Despertando el servidor…',
    'en-vivo': 'En vivo',
    reconectando: 'Reconectando…',
  };
  conexion.dataset.estado = estado;
  conexion.textContent = textos[estado];
}

function mostrarError(el: HTMLElement, mensaje: string | null) {
  el.hidden = !mensaje;
  el.textContent = mensaje ?? '';
}

// ---------- Render ----------

function filaProducto(p: Producto): HTMLTableRowElement {
  const fila = document.createElement('tr');
  fila.dataset.id = String(p.id);
  if (p.stock === 0) fila.classList.add('agotado');
  const stock = p.stock === 0 ? '<span class="sin-stock">Sin stock</span>' : String(p.stock);
  fila.innerHTML = `<th scope="row"></th><td class="sku"></td><td class="num">${stock}</td>`;
  fila.cells[0]!.textContent = p.nombre;
  fila.cells[1]!.textContent = p.sku;
  return fila;
}

function renderStock() {
  const ordenados = [...productos.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  tablaStock.replaceChildren(...ordenados.map(filaProducto));
}

function resaltar(id: number) {
  const fila = tablaStock.querySelector<HTMLElement>(`tr[data-id="${id}"]`);
  if (!fila) return;
  fila.classList.remove('cambio');
  void fila.offsetWidth; // reinicia la animación si llegan dos lecturas seguidas
  fila.classList.add('cambio');
}

function textoMovimiento(m: Movimiento): { cosa: string; accion: string; clase: string } {
  if (m.resultado === 'etiqueta_nueva') return { cosa: `Etiqueta nueva ${m.uidEtiqueta}`, accion: 'Sin asignar', clase: 'nueva' };
  if (m.resultado === 'sin_stock') return { cosa: m.productoNombre ?? m.uidEtiqueta, accion: 'Sin stock', clase: 'fallo' };
  return {
    cosa: m.productoNombre ?? m.uidEtiqueta,
    accion: m.tipo === 'entrada' ? '+1' : '−1',
    clase: m.tipo,
  };
}

function renderFeed() {
  feedVacio.hidden = movimientos.length > 0;
  feed.replaceChildren(...movimientos.map((m) => {
    const li = document.createElement('li');
    const { cosa, accion, clase } = textoMovimiento(m);
    const hora = new Date(m.creadoEn).toLocaleTimeString('es-PY', { hour12: false });
    li.innerHTML = '<time></time><span class="cosa"></span><span class="accion"></span><span class="origen"></span>';
    li.className = clase;
    const [t, c, a, o] = li.children as unknown as HTMLElement[];
    t!.textContent = hora;
    t!.setAttribute('datetime', m.creadoEn);
    c!.textContent = cosa;
    a!.textContent = accion;
    o!.textContent = m.origen === 'lector' ? 'Lector' : 'Simulador';
    return li;
  }));
}

function renderModo() {
  document.querySelectorAll<HTMLButtonElement>('[data-modo]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.modo === modo));
  });
}

function renderSimulador() {
  const botones = [...productos.values()]
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
    .map((p) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = `Acercar ${p.nombre}`;
      b.addEventListener('click', () => lecturaSimulada(p.uidEtiqueta));
      return b;
    });
  const desconocida = document.createElement('button');
  desconocida.type = 'button';
  desconocida.className = 'desconocida';
  desconocida.textContent = 'Etiqueta desconocida';
  desconocida.addEventListener('click', () => lecturaSimulada(uidAleatorio()));
  botonesSim.replaceChildren(...botones, desconocida);
}

function mostrarEtiquetaNueva(uid: string) {
  // Si el formulario ya muestra esta etiqueta, no se reinicia: se perdería lo que se escribió.
  if (!panelNueva.hidden && formNueva.dataset.uid === uid) return;
  $('nueva-uid').textContent = uid;
  formNueva.dataset.uid = uid;
  formNueva.reset();
  mostrarError(errorNueva, null);
  panelNueva.hidden = false;
  formNueva.querySelector<HTMLInputElement>('input[name="nombre"]')!.focus();
}

// ---------- Datos ----------

function agregarMovimiento(m: Movimiento) {
  if (movimientos.some((x) => x.id === m.id)) return;
  movimientos = [m, ...movimientos].slice(0, MAX_FEED);
  renderFeed();
}

// Último movimiento aplicado a cada producto: una respuesta que llega tarde
// no puede pisar un stock más nuevo que ya llegó por tiempo real.
const ultimoMovimiento = new Map<number, number>();

function aplicarLectura(r: ResultadoLectura, desdeEstaPestana = false) {
  if (r.producto) {
    const id = r.producto.id;
    const idMov = r.movimiento?.id ?? 0;
    if (idMov > (ultimoMovimiento.get(id) ?? 0)) {
      ultimoMovimiento.set(id, idMov);
      productos.set(id, r.producto);
      renderStock();
      resaltar(id);
    }
  }
  if (r.movimiento) agregarMovimiento(r.movimiento);
  // El formulario se abre solo para quien acercó la etiqueta (esta pestaña o el lector real),
  // no en las pantallas de los demás visitantes de la demo.
  const esPropia = desdeEstaPestana || r.movimiento?.origen === 'lector';
  if (r.resultado === 'etiqueta_nueva' && r.movimiento && esPropia) mostrarEtiquetaNueva(r.movimiento.uidEtiqueta);
}

async function cargarTodo() {
  const lento = setTimeout(() => estadoConexion('despertando'), 2000);
  try {
    const [lista, movs, m] = await Promise.all([api.obtenerProductos(), api.obtenerMovimientos(), api.obtenerModo()]);
    productos.clear();
    ultimoMovimiento.clear();
    lista.forEach((p) => productos.set(p.id, p));
    movimientos = movs;
    modo = m.modo;
    renderStock();
    renderFeed();
    renderModo();
    renderSimulador();
  } finally {
    clearTimeout(lento);
  }
}

function uidAleatorio(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

async function lecturaSimulada(uid: string) {
  try {
    mostrarError(errorSim, null);
    aplicarLectura(await api.simular(uid), true); // el evento SSE llega también; los duplicados se descartan
  } catch (error) {
    mostrarError(errorSim, (error as Error).message);
  }
}

// ---------- Tiempo real ----------

function conectarEventos() {
  const fuente = new EventSource('/api/eventos');
  let conectadoAntes = false;
  fuente.addEventListener('open', () => {
    estadoConexion('en-vivo');
    if (conectadoAntes) void cargarTodo(); // al reconectar puede haberse perdido algo
    conectadoAntes = true;
  });
  fuente.addEventListener('error', () => estadoConexion('reconectando'));
  fuente.addEventListener('lectura', (e) => aplicarLectura(JSON.parse((e as MessageEvent).data)));
  fuente.addEventListener('producto', (e) => {
    const p: Producto = JSON.parse((e as MessageEvent).data);
    productos.set(p.id, p);
    renderStock();
    renderSimulador();
    resaltar(p.id);
  });
  fuente.addEventListener('modo', (e) => {
    modo = JSON.parse((e as MessageEvent).data).modo;
    renderModo();
  });
  fuente.addEventListener('reinicio', () => {
    panelNueva.hidden = true;
    void cargarTodo();
  });
}

// ---------- Acciones ----------

document.querySelectorAll<HTMLButtonElement>('[data-modo]').forEach((b) => {
  b.addEventListener('click', async () => {
    const nuevo = b.dataset.modo as TipoMovimiento;
    modo = nuevo;
    renderModo();
    try {
      await api.cambiarModo(nuevo);
    } catch (error) {
      mostrarError(errorSim, (error as Error).message);
    }
  });
});

formNueva.addEventListener('submit', async (e) => {
  e.preventDefault();
  const datos = new FormData(formNueva);
  try {
    await api.crearProducto({
      nombre: String(datos.get('nombre')),
      sku: String(datos.get('sku')),
      uidEtiqueta: formNueva.dataset.uid ?? '',
    });
    panelNueva.hidden = true;
  } catch (error) {
    mostrarError(errorNueva, (error as Error).message);
  }
});

$('descartar-nueva').addEventListener('click', () => { panelNueva.hidden = true; });

$('reiniciar').addEventListener('click', async () => {
  if (!confirm('¿Volver a los datos de ejemplo? Se borran los productos creados y los movimientos.')) return;
  try {
    await api.reiniciarDemo();
  } catch (error) {
    mostrarError(errorSim, (error as Error).message);
  }
});

estadoConexion('conectando');
cargarTodo().catch(() => estadoConexion('reconectando'));
conectarEventos();
