# Inventario RFID en tiempo real

Un ESP32 con un lector RFID RC522 lee las etiquetas de los productos, y una API en Node.js con TypeScript registra cada lectura como entrada o salida de stock. El panel web muestra el inventario actualizado al instante.

Hecho por [Satoshi Goto](https://satoshigoto.vercel.app), full stack developer e ingeniero electrónico.

**Demo en vivo:** https://inventario-rfid-xese.onrender.com, con simulador incluido para probarla sin hardware. Si nadie la usó en los últimos 15 minutos, tarda unos 50 segundos en despertar.

## Cómo funciona

1. En el panel eliges el modo del lector: **Entrada** o **Salida**.
2. Acercas un producto al lector (o tocas su botón en el simulador).
3. El stock sube o baja y el movimiento aparece en la lista de todos los paneles abiertos, sin recargar.
4. Si la etiqueta no pertenece a ningún producto, el panel ofrece crear uno con ella.
5. No se puede sacar un producto sin stock: queda registrado como intento fallido.

## Arquitectura

### Componentes y cómo se conectan

```mermaid
flowchart LR
    subgraph Hardware["Hardware (en el local)"]
        TAG["Etiqueta RFID<br/>13,56 MHz"]
        RC["Lector RC522"]
        ESP["ESP32<br/>firmware Arduino/C++"]
        TAG -- "radio, ~3 cm" --> RC
        RC -- "bus SPI" --> ESP
    end

    subgraph Navegador["Navegador del usuario"]
        PANEL["Panel web<br/>Vite + TypeScript"]
        SIM["Simulador<br/>(botones del panel)"]
    end

    subgraph Render["Render (servidor Node.js)"]
        API["API Fastify<br/>rutas, validación, límites"]
        PROC["Procesador de lecturas<br/>ventana 2 s + transacción"]
        BUS["Bus de eventos<br/>en memoria"]
        SSE["Ruta /api/eventos<br/>Server-Sent Events"]
        API --> PROC
        PROC --> BUS
        BUS --> SSE
    end

    DB[("PostgreSQL<br/>Neon, São Paulo")]

    ESP -- "WiFi + HTTPS<br/>POST /api/lecturas<br/>con X-API-Key" --> API
    SIM -- "POST /api/simular<br/>sin clave, 30/min" --> API
    PANEL -- "GET/POST/PUT<br/>productos, modo" --> API
    PROC -- "SQL con TLS" --> DB
    SSE -- "eventos en vivo" --> PANEL
```

El ESP32 y el simulador entran por puertas distintas (una con clave y otra con límite de uso), pero las dos llaman al **mismo procesador**: la lógica de stock existe en un solo lugar.

### Recorrido de una lectura

```mermaid
sequenceDiagram
    autonumber
    participant E as ESP32 + RC522
    participant A as API Fastify
    participant V as Ventana 2 s
    participant D as PostgreSQL
    participant B as Bus de eventos
    participant P as Paneles abiertos

    E->>A: POST /api/lecturas {uid} + X-API-Key
    A->>A: Valida la clave (timingSafeEqual) y el cuerpo
    A->>V: ¿Esta etiqueta se leyó hace menos de 2 s?
    alt Repetida
        V-->>A: Sí
        A-->>E: resultado "ignorada"
    else Nueva lectura
        A->>D: BEGIN
        A->>D: Lee el modo del lector y busca el producto por UID
        alt UID sin producto
            A->>D: INSERT movimiento (etiqueta_nueva)
        else Entrada
            A->>D: UPDATE stock = stock + 1
            A->>D: INSERT movimiento (ok)
        else Salida
            A->>D: UPDATE stock = stock - 1 WHERE stock > 0
            A->>D: INSERT movimiento (ok o sin_stock)
        end
        A->>D: COMMIT
        A->>B: emitir("lectura", resultado)
        B->>P: event: lectura (SSE)
        A-->>E: resultado: entrada / salida / sin_stock / etiqueta_nueva
        E->>E: LED: 1 parpadeo si salió bien, 3 si no
    end
```

### Modelo de datos

```mermaid
erDiagram
    productos ||--o{ movimientos : "registra"
    productos {
        serial id PK
        text nombre
        text sku UK
        text uid_etiqueta UK
        integer stock "CHECK stock >= 0"
        timestamptz creado_en
    }
    movimientos {
        serial id PK
        integer producto_id FK "null si la etiqueta es nueva"
        text uid_etiqueta
        text tipo "entrada | salida"
        text resultado "ok | sin_stock | etiqueta_nueva"
        text origen "lector | simulador"
        timestamptz creado_en
    }
    lector {
        integer id PK "siempre 1"
        text modo "entrada | salida"
    }
```

- `productos` guarda el stock actual. `movimientos` es el historial: cada lectura deja una fila, incluso las fallidas.
- `lector` tiene una sola fila (la restricción `id = 1` lo garantiza) con el modo actual. Vive en la base y no en memoria, para que sobreviva a un reinicio del servidor.

### Despliegue

```mermaid
flowchart LR
    DEV["git push a main"] --> GH["GitHub<br/>satoshiGoto/inventario-rfid"]
    GH -- "Blueprint render.yaml" --> BUILD["Render: npm ci + npm run build"]
    BUILD --> RUN["Render: npm start<br/>migraciones + semilla + servidor"]
    RUN -- "DATABASE_URL" --> NEON[("Neon PostgreSQL")]
    USER["Visitante"] -- "HTTPS" --> CF["Cloudflare"] --> LB["Balanceador de Render"] --> PX["Proxy local"] --> RUN
```

Cada `git push` a `main` dispara un nuevo despliegue. Al arrancar, el servidor aplica las migraciones pendientes y, si la base está vacía, carga los productos de ejemplo. Entre el visitante y el servidor hay tres proxies; por eso `TRUST_PROXY=3`, para que el límite de uso se aplique por visitante y no a todos juntos.

### Dónde está cada cosa

| Archivo | Responsabilidad |
|---|---|
| `src/server/index.ts` | Punto de entrada: lee la configuración, migra, siembra, arranca y apaga ordenadamente. |
| `src/server/config.ts` | Variables de entorno: `DATABASE_URL`, `API_KEY`, `PORT` y `TRUST_PROXY`. |
| `src/server/db.ts` | Pool de conexiones, SSL (verificado fuera de localhost) y migraciones. |
| `src/server/migraciones/*.sql` | Esquema de la base. Cada archivo se aplica una sola vez. |
| `src/server/repositorio.ts` | Consultas SQL de productos, movimientos y modo. |
| `src/server/lecturas.ts` | Regla de negocio: normaliza el UID y aplica la lectura dentro de una transacción. |
| `src/server/ventana.ts` | Descarta la misma etiqueta si llega dos veces en menos de 2 s. |
| `src/server/eventos.ts` | Bus de eventos que conecta la lógica con los paneles. |
| `src/server/app.ts` | Rutas HTTP, validación, clave, límites de uso, SSE y archivos del panel. |
| `src/server/semilla.ts` | Productos de ejemplo y reinicio de la demo. |
| `panel/` | Interfaz web: inventario, movimientos, modo, simulador y alta de etiquetas. |
| `firmware/inventario_rfid/` | Programa del ESP32: lee la etiqueta, la envía y hace parpadear el LED. |
| `tests/` | 38 pruebas con Vitest contra un PostgreSQL real en Docker. |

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
