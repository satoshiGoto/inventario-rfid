# Inventario RFID en tiempo real

Un ESP32 con un lector RFID RC522 lee las etiquetas de los productos, y una API en Node.js con TypeScript registra cada lectura como entrada o salida de stock. El panel web muestra el inventario actualizado al instante.

Hecho por [Satoshi Goto](https://satoshigoto.vercel.app), full stack developer e ingeniero electrónico.

**Demo en vivo:** https://inventario-rfid-xese.onrender.com, con simulador incluido para probarla sin hardware. Si nadie la usó en los últimos 15 minutos, tarda unos 50 segundos en despertar.

## Cómo funciona

```
Etiqueta RFID → ESP32 + RC522 → POST /api/lecturas → Node.js (TypeScript) → PostgreSQL
                                                          ↓
                                       Panel web (actualización en tiempo real)
Simulador del panel → POST /api/simular → mismo camino que el ESP32
```

1. En el panel eliges el modo del lector: **Entrada** o **Salida**.
2. Acercas un producto al lector (o tocas su botón en el simulador).
3. El stock sube o baja y el movimiento aparece en la lista de todos los paneles abiertos, sin recargar.
4. Si la etiqueta no pertenece a ningún producto, el panel ofrece crear uno con ella.
5. No se puede sacar un producto sin stock: queda registrado como intento fallido.

## Correrlo en tu computadora

Necesitas Node.js 22 o superior y Docker.

```bash
npm install
docker compose up -d db          # PostgreSQL en el puerto 5434
cp .env.example .env
npm run build && npm start       # http://localhost:3000
npm test                         # 38 pruebas, sin hardware
```

Para desarrollar con recarga automática, abre dos terminales: `npm run dev:server` y `npm run dev:panel`.

La primera vez que arranca con la base vacía, carga 6 productos de ejemplo de un minimercado.

## API

| Método y ruta | Para qué |
|---|---|
| `POST /api/lecturas` | La usa el ESP32. Cuerpo `{ "uid": "04A1B2C3" }` y encabezado `X-API-Key`. |
| `POST /api/simular` | La usa el simulador. Igual que la anterior, sin clave, con límite de 30 por minuto. |
| `GET /api/productos` / `POST /api/productos` | Listar o crear productos (`nombre`, `sku`, `uidEtiqueta`). |
| `GET /api/movimientos?limite=50` | Últimos movimientos. |
| `GET /api/lector/modo` / `PUT /api/lector/modo` | Ver o cambiar el modo (`entrada` / `salida`). |
| `GET /api/eventos` | Server-Sent Events: `lectura`, `producto`, `modo` y `reinicio`. |
| `POST /api/demo/reiniciar` | Vuelve a los datos de ejemplo. |
| `GET /api/salud` | Para el monitoreo de Render. |

Una lectura responde con `resultado`: `entrada`, `salida`, `sin_stock`, `etiqueta_nueva` o `ignorada`.

## Hardware

**Lista de compras:** placa ESP32 DevKit (ESP32-WROOM-32), módulo RC522 con tarjetas o llaveros RFID, cables jumper hembra-hembra, protoboard y cable USB.

**Conexión del RC522 al ESP32:**

| RC522 | ESP32 |
|---|---|
| SDA (SS) | GPIO 5 |
| SCK | GPIO 18 |
| MOSI | GPIO 23 |
| MISO | GPIO 19 |
| RST | GPIO 22 |
| 3.3V | 3V3 (**nunca a 5V**) |
| GND | GND |

**Cargar el programa:**

1. Instala el [Arduino IDE](https://www.arduino.cc/en/software).
2. En *Preferencias*, agrega esta URL de placas: `https://espressif.github.io/arduino-esp32/package_esp32_index.json`. Después, en *Gestor de placas*, instala **esp32** de Espressif.
3. En *Gestor de librerías*, instala **MFRC522** (de GithubCommunity).
4. Abre `firmware/inventario_rfid/inventario_rfid.ino`.
5. Copia `config.example.h` como `config.h` en la misma carpeta y completa tu WiFi, la URL de la API y la API key.
6. Elige la placa **ESP32 Dev Module** y el puerto USB, y toca *Subir*.
7. Abre el *Monitor serie* a 115200 baudios y acerca una etiqueta.

El LED azul de la placa parpadea una vez si la lectura se registró, y tres veces rápido si no había stock, la etiqueta es nueva o hubo un error.

## Decisiones técnicas

- **HTTP en lugar de MQTT.** Para una primera versión, el ESP32 envía cada lectura con un POST: es lo más simple de publicar y de depurar. El envío vive solo en el firmware, así que pasar a MQTT no cambia el resto del sistema.
- **Server-Sent Events en lugar de WebSockets.** El panel solo recibe datos; SSE alcanza, reconecta solo y no necesita librerías.
- **El stock nunca es negativo**, ni con dos lecturas al mismo tiempo: la resta se hace en un único `UPDATE ... WHERE stock > 0` dentro de una transacción, y la base tiene un `CHECK (stock >= 0)`.
- **Ventana de 2 segundos por etiqueta.** Si un producto queda apoyado en el lector, no se cuenta dos veces.
- **SQL directo** con `pg` y migraciones en archivos `.sql`, sin ORM.

## Limitaciones

- El RC522 lee una etiqueta a la vez, a unos 3 cm. Para contar decenas de productos de una pasada se usa un lector UHF; el software no cambia, solo el lector.
- El firmware no valida el certificado HTTPS del servidor (`setInsecure`). Alcanza para una demo, no para producción.
- En el plan gratuito de Render, el servidor se apaga tras 15 minutos sin uso y la primera visita tarda unos 50 segundos.

## Próximos pasos

MQTT, lectores UHF, alertas de stock bajo, usuarios con login y varios depósitos.

## Tecnologías

Node.js, TypeScript, Fastify, PostgreSQL, Server-Sent Events, Vite, Vitest, Docker, ESP32 (Arduino/C++), RC522.
