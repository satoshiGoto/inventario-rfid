# Inventario RFID con ESP32: diseño

Fecha: 2026-12-30

## Intención

Satoshi se postula al área de soluciones con hardware de Segel, una integradora paraguaya que vende RFID, IoT y software a medida. Este proyecto demuestra en un solo caso lo que esa área necesita: un dispositivo que lee etiquetas RFID, un backend en TypeScript que recibe y guarda los datos, y un panel que muestra el inventario en tiempo real. Va en GitHub, en el portafolio (satoshigoto.vercel.app) y en el CV.

Plazo: unos días. Versión simple pero completa.

## Objetivos

- Leer etiquetas con un ESP32 y un RC522 y registrar cada lectura como entrada o salida de stock.
- Panel web que actualiza el stock y los movimientos al instante, sin recargar.
- Demo pública que funciona sin hardware, con un simulador integrado en el panel.
- Código y README que se puedan explicar de punta a punta en una entrevista.

## No objetivos (por ahora)

- Usuarios, login o permisos en el panel.
- Varios depósitos o sucursales.
- Lectores UHF y lectura masiva de etiquetas.
- MQTT (queda como próximo paso en el README).
- Alertas de stock bajo, reportes o exportaciones.

## Antiobjetivos

- Una demo que solo funcione con el hardware conectado: quien abra el portafolio tiene que poder probarla.
- Complejidad que no se pueda explicar en cinco minutos.

## Restricciones

- El hardware todavía no está comprado. El simulador va primero y el ESP32 se conecta al final sin cambiar el backend.
- El RC522 lee una etiqueta a la vez, a unos 3 cm (13,56 MHz). El flujo es "acercar el producto al lector".
- Hosting gratuito. El servicio tiene que mantener conexiones abiertas para el tiempo real, así que no puede ser una función serverless.

## Enfoques considerados

1. **API web simple con panel en tiempo real (elegido).** El ESP32 envía cada lectura por HTTP a un único servicio en Node.js con TypeScript, que guarda en PostgreSQL y envía los cambios al panel. Es lo más rápido de terminar y de explicar, y se puede publicar con demo.
2. **MQTT.** Es el estándar de IoT, pero suma un broker que hay que configurar y publicar. No entra en el plazo.
3. **NestJS + React separados.** Es más código para el mismo resultado.

Satoshi eligió el enfoque 1. El envío desde el ESP32 queda aislado en el firmware, así que pasar a MQTT más adelante no toca el resto.

## Cómo funciona

### Flujo

```
Etiqueta RFID → ESP32 + RC522 → POST /api/lecturas → Node.js (TypeScript) → PostgreSQL
                                                          ↓
                                       Panel web (actualización en tiempo real)
Simulador del panel → POST /api/simular → mismo camino que el ESP32
```

### Modelo de datos (PostgreSQL)

- `productos`: id, nombre, sku, uid_etiqueta (único), stock (entero, no negativo), creado_en.
- `movimientos`: id, producto_id (nulo si la etiqueta no está asignada), uid_etiqueta, tipo (`entrada` | `salida`), origen (`lector` | `simulador`), creado_en.
- `lector`: una sola fila con el modo actual (`entrada` | `salida`).

El stock se guarda en `productos.stock` y se actualiza en la misma transacción que crea el movimiento. Una salida con stock 0 se rechaza y queda registrada como intento fallido en el feed.

### Reglas de una lectura

1. Llega un UID de etiqueta.
2. Si la etiqueta pertenece a un producto, se aplica el modo actual del lector: entrada suma 1 y salida resta 1.
3. Si la etiqueta no está asignada, aparece en el panel como "Etiqueta nueva" con la opción de crear un producto con ella. No modifica el stock.
4. Si llegan lecturas repetidas de la misma etiqueta en menos de 2 segundos, se ignoran. Así se evita contar dos veces cuando el producto queda apoyado en el lector.

### API

- `POST /api/lecturas`: la usa el ESP32. Requiere el encabezado `X-API-Key`. Cuerpo: `{ "uid": "04A1B2C3" }`. Responde con el resultado (`entrada`, `salida`, `sin_stock`, `etiqueta_nueva` o `ignorada`) para que el ESP32 dé una señal con el LED.
- `POST /api/simular`: la usa el panel. Cuerpo: `{ "uid": "..." }`. Hace lo mismo que una lectura real, con origen `simulador`. Tiene un límite de pedidos por minuto.
- `GET /api/productos` y `POST /api/productos`: listar productos y crear uno (nombre, sku y uid_etiqueta).
- `GET /api/movimientos?limite=50`: últimos movimientos.
- `PUT /api/lector/modo`: cambiar entre entrada y salida.
- `GET /api/eventos`: Server-Sent Events. Envía `lectura`, `producto` y `modo` cada vez que algo cambia.
- `POST /api/demo/reiniciar`: vuelve a los datos de ejemplo. Lo usa el botón "Reiniciar demo".

### Panel

Es una sola página, servida por el mismo servicio. Tiene:

- Tabla de stock por producto. La fila que cambia se resalta un instante.
- Feed de los últimos movimientos: producto, tipo, origen y hora.
- Selector de modo del lector (Entrada / Salida).
- Simulador: un botón por cada etiqueta de ejemplo ("Acercar al lector") y otro para simular una etiqueta desconocida.
- Aviso de etiqueta nueva con un formulario corto para crear el producto.
- Botón "Reiniciar demo".
- Indicador de conexión en tiempo real (conectado / reconectando).

Datos de ejemplo: unos 6 productos de un minimercado paraguayo (yerba, galletitas, gaseosa, etc.), cada uno con su UID ficticio.

### Firmware del ESP32

- Arduino (C++) con la librería MFRC522. Se usa el Arduino IDE porque Satoshi ya lo conoce.
- La red WiFi, la URL de la API y la API key van en un archivo `config.h` que no se sube a GitHub. Se incluye un `config.example.h`.
- Al leer una etiqueta, envía el UID por HTTPS y da una señal con el LED de la placa según la respuesta: un parpadeo si salió bien y tres rápidos si hubo error.
- El README incluye el diagrama de conexión del RC522 al ESP32 (pines SPI).

## Decisiones tomadas por mí (Claude), corregibles

- **Backend:** Fastify con TypeScript. Es liviano y valida bien los datos de entrada.
- **Base de datos:** SQL directo con `pg` y migraciones en archivos `.sql`, sin ORM, para mostrar SQL.
- **Panel:** HTML con TypeScript sin framework, compilado con Vite.
- **Tiempo real:** Server-Sent Events en lugar de WebSockets. Alcanza porque el panel solo recibe, y es más simple.
- **Modo entrada/salida:** un modo global que se cambia desde el panel, en lugar de alternar en cada lectura. Es más claro en una demo.
- **Hosting:** Render (plan gratuito) para el servicio y Neon (plan gratuito) para PostgreSQL. Limitación: Render apaga el servicio tras 15 minutos sin uso y la primera visita tarda unos 50 segundos en despertarlo. El panel muestra "Despertando el servidor…" mientras tanto.
- **Desarrollo local:** PostgreSQL con Docker Compose.
- **Pruebas:** Vitest para las reglas de lectura y la API, contra una base de pruebas.
- **Repositorio:** público, `satoshiGoto/inventario-rfid`.
- **Portafolio:** página nueva del proyecto con el diagrama de flujo y enlaces a la demo y al repositorio. El CV suma una línea en una sección de proyectos si entra en la página.

## Lo que queda para quien lo construya

- Estructura de carpetas, nombres internos y diseño visual del panel. Debe ser coherente con el estilo del portafolio.
- Cómo se ve exactamente el resaltado de cambios y el aviso de etiqueta nueva.
- El límite exacto de pedidos del simulador.

## Pasos que necesitan a Satoshi

- Crear cuentas gratuitas en Render y Neon, o autorizar que se creen con su cuenta de GitHub.
- Comprar el hardware: ESP32 DevKit, RC522 con etiquetas, jumpers, protoboard y cable USB.
- Cargar el firmware en el ESP32 desde el Arduino IDE, con instrucciones paso a paso.
