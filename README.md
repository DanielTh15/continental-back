# pos-api

API del POS de restaurante: NestJS 12 + PostgreSQL 16 + Drizzle ORM. El plan completo está en [`../PLAN.md`](../PLAN.md).

**Estado: Fase 1** · Tema por defecto «Continental» (negro y dorado, el del logo) para el personal y la carta. (login, roles, restaurantes, personal, modo soporte y tema del restaurante).

## Requisitos

- Node 26 (`node -v`).
- PostgreSQL 16 local con dos roles y dos bases:
  - `pos_owner`: dueño de las bases `pos_dev` y `pos_test`. Corre migraciones y semillas.
  - `pos_app`: la API se conecta con este. **No es dueño de las tablas**, así que RLS aplica de verdad.

## Primer arranque

```bash
cp .env.example .env      # claves de pos_app y pos_owner, y un JWT_SECRET al azar (ver el archivo)
npm ci
npm run db:fresh          # reinicia pos_dev, aplica migraciones y siembra el restaurante DEMO
npm run start:dev         # http://localhost:3000/api/health · documentación: http://localhost:3000/api/docs
```

Todas las rutas cuelgan de `/api`. En desarrollo, la web (`pos-web`) las llama por su proxy.

## Comandos

| Comando | Qué hace |
|---|---|
| `npm run start:dev` | API con recarga en caliente (lee `.env`). |
| `npm run db:fresh` | `db:reset` + `db:seed`. **Borra** `pos_dev` y la deja con el DEMO. |
| `npm run db:reset` | Borra los esquemas y aplica todas las migraciones. Solo corre contra `pos_dev`/`pos_test` locales. |
| `npm run db:migrate` | Aplica las migraciones pendientes (sin borrar nada). |
| `npm run db:seed` | Siembra el DEMO. Si ya existe, no hace nada. |
| `npm run db:generate -- --name=<cambio>` | Genera la migración SQL a partir del esquema (`src/core/db/schema`). Revisa el SQL antes de aplicarlo. |
| `npm run carta:importar` | Convierte `db/seeds/carta/carta-original.xlsx` en `carta.json`. Falla si el Excel cambió de forma. |
| `npm test` | Pruebas unitarias (sin base). |
| `npm run test:int` | Pruebas de integración contra `pos_test` (la reinician primero). |
| `npm run check` | Tipos + lint + todas las pruebas + build. Debe quedar en verde antes de cerrar una fase. |

## Fotos de la carta

Se suben desde Administración → Carta (editar un producto → Foto), o todas de una vez desde la carpeta de la diseñadora:

```bash
npm run fotos:importar                      # carpeta ../marca, restaurante "demo", base pos_dev
npm run fotos:importar -- --carpeta D:/marca --reemplazar
```

En la carpeta van `logo.svg` (o .png/.webp/.jpg), `portada.jpg` (foto grande de la portada) y `fotos/<producto>.jpg`. El nombre del archivo es el del producto, sin importar tildes ni mayúsculas. Si el nombre se repite en dos categorías ("Sencillo" está en Perros y en Maicitos), se le agrega la categoría: `perro-sencillo.jpg`. Al final el script lista los archivos que no encontraron su producto y explica por qué. No pisa una foto que ya exista, salvo con `--reemplazar`.

El logo de Continental para la carta (el globo dorado, cuadrado) viene en `db/seeds/marca/logo.webp`:

```bash
npm run fotos:importar -- --carpeta db/seeds/marca --reemplazar
```

**Dónde quedan**: toda la API guarda y lee las fotos a través de `AlmacenamientoArchivos` (`src/modules/media/storage.ts`: guardar, leer, URL pública y borrar). Hoy la implementación es local (`MEDIA_DRIVER=local`): `MEDIA_DIR`, por defecto `storage/media`, **fuera de git** (`/storage` en `.gitignore`; una prueba lo verifica). Para pasar a un bucket compatible con S3 (Cloudflare R2, por ejemplo) se agrega su clase y un valor de `MEDIA_DRIVER` con sus variables; con URL pública, la carta pide las fotos directo al bucket. Pendiente: migrar las fotos existentes al bucket.

## Usuarios del DEMO (solo local)

Clave: la de `SEED_PASSWORD` en `.env` (por defecto `Demo1234!`).

| Usuario | Rol |
|---|---|
| `super` | Super administrador (plataforma) |
| `admin` | Administrador |
| `cajero` | Cajero |
| `mesero` | Mesero |
| `cocina` | Cocina |

## Contrato (OpenAPI) y tipos de la web

Cada ruta declara lo que devuelve con `@Responde(esquema)` (`src/core/api/responde.ts`); los esquemas zod están en `src/core/api/contract.ts` y de ellos salen también los tipos de los servicios (`z.infer`). Con eso:

- `npm run openapi` escribe **`openapi.json`** (versionado). `npm test` falla si la API cambió y no se regeneró, o si una ruta no declara su respuesta.
- Fuera de producción, cada respuesta se valida contra su esquema: una clave de más o un tipo distinto es un `500 RESPUESTA_FUERA_DE_CONTRATO` que dice qué no coincide (las pruebas de integración lo recorren todo).
- En `pos-web`, `npm run api:tipos` genera los tipos desde este `openapi.json`, y su build falla si están desactualizados.

Al cambiar una respuesta: ajusta su esquema en `contract.ts` → `npm run openapi` aquí → `npm run api:tipos` en `pos-web`.

## Rutas (Fases 1 y 2, y la carta pública)

| Ruta | Quién | Qué hace |
|---|---|---|
| `POST /api/auth/login` | público | Usuario y clave → token de acceso (15 min) + cookie `httpOnly` del refresh. |
| `POST /api/auth/refresh` | público (cookie) | Rota el refresh. Sin cookie: `204` (no hay sesión). Reutilizado: `401` y se cierra esa sesión en todos lados. |
| `POST /api/auth/logout` | público (cookie) | Revoca el refresh. |
| `GET /api/auth/me` | con sesión | Persona, restaurante, modo soporte y tema. |
| `POST /api/auth/change-password` | con sesión | Cambia la clave propia y cierra las demás sesiones. |
| `GET/POST /api/staff`, `PATCH /api/staff/:id`, `POST /api/staff/:id/reset-password` | administrador | Personal del restaurante (cajero, mesero, cocina), con clave temporal. |
| `GET /api/theme` · `PUT /api/theme` | personal · administrador | Tema predefinido y modo por defecto del restaurante. |
| `GET /api/theme/carta` · `PUT /api/theme/carta` | administrador | Apariencia de la **carta del cliente**, aparte del tema del personal: `fondo` (`clara`, `gris`, `vainilla`, `oscura`) y `color` (`tomate`, `naranja`, `verde`, `azul` o uno propio `#rrggbb`). Un color propio debe cumplir AA (texto blanco encima y precios sobre el fondo claro elegido), si no → `422 COLOR_SIN_CONTRASTE`. Trae `publicCode` para "Ver la carta". Auditado (`CARTA_APARIENCIA_CAMBIADA`). |
| `GET /api/menu` | administrador | La carta completa para administrarla (incluye lo desactivado) y su `version`. |
| `POST/PATCH /api/menu/stations`, `/categories`, `/products`, `/products/:id/variants`, `/variants/:id`, `/modifier-groups`, `/modifier-groups/:id/modifiers`, `/modifiers/:id` | administrador | Estaciones de cocina, categorías, productos con sus precios y adicionales. Nada se borra: `isActive: false`. |
| `POST /api/menu/reorder` | administrador | Orden de una lista (`kind` + `ids` en el orden nuevo). |
| `PUT /api/menu/products/:id/photo` · `DELETE /api/menu/products/:id/photo` | administrador | Foto opcional del producto (`multipart/form-data`, campo `foto`): solo JPG, PNG o WebP de hasta 5 MB, reconocidos por su contenido y no por la extensión. Se guarda en WebP 480×360 y 1200×900, sin metadatos (se va el GPS). Quitarla la deja en `null`. Las dos quedan en la auditoría (`FOTO_CAMBIADA`, `FOTO_QUITADA`). |
| `PUT /api/menu/products/:id/sold-out` | cocina, caja, administrador | Agotado por hoy ("86"), auditado. |
| `GET /api/floor`, `POST/PATCH /api/floor/zones`, `/tables`, `POST /api/floor/tables/bulk`, `POST /api/floor/reorder` | administrador | Salón: zonas y mesas ("Mesa 13" … "Mesa 16" de una vez). |
| `GET/POST /api/payment-methods`, `PATCH /:id`, `POST /reorder` | administrador | Medios de pago con comisión en puntos básicos (auditada). |
| `GET /api/bootstrap/mesero` | mesero, caja, administrador | Carta + mesas + tema, solo lo activo. `ETag` débil (`W/"c<catálogo>-t<tema>"`): con `If-None-Match` igual responde `304` sin cuerpo. |
| `/api/platform/...` | super administrador | Restaurantes, sus administradores, activar/desactivar y modo soporte. |
| `GET /api/health` · `GET /api/ready` | público | Vida del proceso y base de datos. |
| `GET /api/public/fotos/<clave>-<s|l>.webp` | público | Fotos de la carta, con caché de un año (cada foto nueva tiene otra clave). Solo sirve nombres con ese formato exacto. |
| `PUT /api/menu/featured` | administrador | Platos destacados en la carta pública (el carrusel de la portada): `{ productIds }`, hasta 5, en orden; lista vacía = ninguno. Solo platos activos del restaurante (`422 DESTACADO_INVALIDO`). Auditado (`DESTACADOS_CAMBIADOS`). |
| `GET /api/public/carta/:codigo` | público (sin sesión) | Carta que ve el cliente, **solo lectura**: nombres, descripciones, precios, agotado, colores de categoría, adicionales, la apariencia (`theme`) y los destacados disponibles en orden (`featured`). Nada de estaciones, costos, personal ni configuración. Un código desconocido o un restaurante desactivado → `404 CARTA_NO_ENCONTRADA`. `ETag` + `Cache-Control: public, no-cache` (siempre se revalida: 304 sin cuerpo si no cambió, y un cambio de Apariencia se ve al volver a abrirla); límite de 120 por minuto por IP. El DEMO tiene el código `demo`. |

## Copias de seguridad

- `scripts/respaldo.sh [carpeta]`: `pg_dump` comprimido en `respaldos/` (ignorada por git); guarda los últimos 14. Con `RESPALDO_CLAVE` sale cifrado con AES-256 (`.dump.enc`) para guardarlo fuera del local. Programarlo cada noche (cron: `0 3 * * * cd /ruta/pos-api && scripts/respaldo.sh`).
- `scripts/probar-respaldo.sh <archivo>`: lo restaura en una base temporal, compara las filas de cada tabla con la base y la borra. El rol de `MIGRATIONS_URL` necesita `CREATEDB` (`alter role pos_owner createdb`). Un respaldo que no se prueba no sirve: correrlo al menos cada semana.

## Reglas que el código hace cumplir

- **Permisos en la API, no en la pantalla.** Toda ruta sin `@Can(...)` se **niega por defecto** (`@nestjs/authorization`). Orden de los guards: autenticación → permisos por rol → reglas de acceso (restaurante desactivado, clave temporal, modo soporte solo lectura) → límite de peticiones.
- **La persona se carga en cada petición** (`pos.auth_principal`): desactivar, cambiar el rol o la clave se aplica al instante (el token lleva `ver` = `token_version`).
- **Login**: claves con scrypt (`PasswordHasher`), usuario inexistente y clave mala responden igual; 5 fallos bloquean ese usuario 15 min; además 30 intentos por IP cada 15 min (`LOGIN_IP_LIMIT`).
- **RLS en toda tabla** del esquema `pos`. Cada transacción fija el contexto con `inTenant()`, `inPlatform()` o `asUser()` (`src/core/db/tx.ts`); sin contexto no se ve nada. Una prueba falla si una tabla queda sin RLS. En la migración de cada tabla nueva: `select pos_meta.apply_tenant_rls('pos.<tabla>');`.
- **Aislamiento probado en todas las rutas**: `test/isolation.int-spec.ts` recorre el OpenAPI con las sesiones de otro restaurante; las rutas nuevas entran solas.
- **La API no arranca con un rol que salte RLS**: superusuario, `BYPASSRLS` o dueño de las tablas (`src/core/db/role-check.ts`).
- **Nada se borra**: `pos_app` no tiene `DELETE` ni `TRUNCATE`; la auditoría (`pos.audit_events`) no se edita ni se borra, ni siquiera el dueño.
- **Logs sin datos sensibles**: se ocultan campos por cualquier palabra de su nombre (`customerPhone`, `passwordHash`, `accessToken`, `set-cookie`...) y teléfonos, correos y tokens dentro del texto (`src/core/logging`).
- **Validación** con zod (`@Body({ schema })`) y mensajes en español; errores `{ code, message, details?, requestId }`.
- **Carta**: nombres únicos sin importar mayúsculas (choque → `409` con el mensaje exacto); un producto activo siempre tiene un precio activo; una estación con categorías activas no se desactiva; quitar un grupo de adicionales de un producto lo desactiva en el vínculo; cada cambio de precio queda en la auditoría (`PRECIO_CAMBIADO`, `PRECIO_ADICIONAL_CAMBIADO`, `PRECIO_NUEVO`). Cualquier cambio de carta, salón, estaciones o medios de pago sube `tenant_settings.catalog_version` (trigger): será el ETag del bootstrap del mesero.
- **Salón**: nombres de zona y de mesa únicos por sede; una zona con mesas activas no se desactiva; crear varias mesas no crea ninguna si alguna ya existe (y dice cuáles). **Medios de pago**: siempre queda un efectivo activo (la caja lo cuenta al cerrar).
- **Carta pública**: el código (`tenants.public_code`) se traduce a su restaurante con `pos.public_tenant_by_code()` (del dueño; solo devuelve el id y solo si el restaurante está activo) y después se lee con RLS como cualquier otra petición. Cada campo de la respuesta está escrito a mano y una prueba falla si aparece una clave que no está en la lista permitida. La apariencia de la carta (`tenant_themes.carta_fondo` y `carta_color`, por defecto clara + tomate) va aparte del tema del personal; los destacados son `products.featured_rank` (1 a 5, único por restaurante).
- **Dinero** en pesos enteros y porcentajes en puntos básicos (`src/core/money`); **fechas** en UTC con el día de negocio de Bogotá (`src/core/time`).

## Estructura

```
src/
  core/        auth (principal, políticas, guard de acceso) · audit · config · db (esquema, RLS,
               transacciones) · errors · logging · money · rate-limit · time · ids
  modules/     auth · platform (super administrador) · users (personal) · tenants (tema) · menu (carta) ·
               floor (salón) · payment-methods · bootstrap (datos del mesero con ETag) ·
               public-menu (carta pública sin sesión)
  health/      /api/health y /api/ready
db/
  migrations/  SQL generado por drizzle-kit + SQL escrito a mano (RLS, permisos, funciones de login)
  seeds/       semilla del DEMO y carta del Excel (carta-original.xlsx → carta.json); demo-showcase.ts:
               código público y descripciones de ejemplo (se agregan también a un DEMO que ya existía)
  tools/       migrar y reiniciar
scripts/       importar la carta del Excel y las fotos de la diseñadora (fotos:importar)
storage/       fotos de la carta (MEDIA_DIR; ignorada por git)
test/          integración contra pos_test (sesión, roles, plataforma, personal, tema, carta, salón,
               medios de pago, bootstrap, aislamiento, RLS)
```
