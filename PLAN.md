# PLAN · POS Restaurante v2 (Angular + NestJS + PostgreSQL)

> Estado: **aprobado con ajustes (2026-11-27)**. Fases 0 y 1 aprobadas (commit en los dos repos). **Fase 2 en pausa desde el 2026-11-28** (bloques 1 y 2 con commit; el bloque 3 Apariencia y el plano quedan pendientes), igual que la propuesta de generar los tipos desde el OpenAPI. Se retoman **después de la reunión**. Mientras tanto, la prioridad es la **demo visual de la carta pública** (ver "Demo visual" en §6).
> Puertos: la app usa 3000 (API) y 4200 (web), que son los del dueño. Los procesos de prueba de Claude usan 3100 y 4300 y se apagan al terminar.
> Referencia: `pos-restaurante/` (React + Supabase), solo de consulta: no se modifica.
> Proyectos: `Restaurant/pos-web` (Angular) y `Restaurant/pos-api` (Nest).

## 0. Entorno y decisiones aprobadas

### 0.1 Entorno real (revisado en la Fase 0)

| Tema | Versión / estado |
|---|---|
| Node | 26.13.1 (nvm). Trae Temporal (fechas con zona horaria) y quita los tipos de TypeScript de forma nativa. |
| `pos-web` | Angular 22.3 (standalone, **zoneless y OnPush por defecto**, Signal Forms estables, `@Service`), TypeScript 6, Vitest 5 con `@angular/build:unit-test`. |
| `pos-api` | NestJS 12.6 en **CommonJS** (los paquetes de Nest son ESM y se cargan con `require(esm)`), TypeScript 6. Traía Jest: **se cambió a Vitest** con `unplugin-swc` (metadata de decoradores). |
| PostgreSQL | 16.9 local (`C:\Program Files\PostgreSQL\16\bin`, fuera del PATH: los scripts no dependen de `psql`). Zona del servidor `America/Bogota`; las sesiones de la API van en UTC. |
| Roles | `pos_owner` (dueño de `pos_dev` y `pos_test`; corre migraciones y semillas) y `pos_app` (la API). Ninguno es superusuario ni tiene `BYPASSRLS`, y no son miembros uno del otro. `pos_owner` no puede crear bases (`CREATEDB` no), así que las pruebas no clonan bases: cada prueba crea su propio restaurante. |

### 0.2 Decisiones aprobadas

| # | Tema | Decisión |
|---|---|---|
| 1 | Conexión | `DATABASE_URL` (pos_app) y `MIGRATIONS_URL` (pos_owner) en `pos-api/.env`, ignorado por git; `.env.example` sin claves. **La API no arranca y una prueba falla si se conecta con un rol que salta RLS.** |
| 2 | Alcance | Domicilios **sí**, en la Fase 4. QR del cliente al final (Fase 8). |
| 3 | ORM | **Drizzle** (v1 RC, con `@nestjs/drizzle`). |
| 4 | UI | Tailwind 4 + Angular CDK + kit propio. |
| 5 | Sedes | Una sede por restaurante en la interfaz; `branch_id` en el esquema. |
| 6 | Autorización del admin | **PIN de 4 a 6 dígitos**, con límite de intentos y bloqueo temporal. La clave completa sigue sirviendo. |
| 7 | Impresión | Sin térmica por ahora (o no se sabe aún): **impresión desde el navegador** (80 mm y PDF). |
| 8 | Datos | **Arranque limpio** con la carta del Excel; no se migra nada de Supabase. |
| 9 | DIAN | Solo se anota el número de la factura externa. |
| 10 | Pruebas | **Vitest** en Nest y en Angular. |
| 11 | Node | 26.13.1. |
| — | Fases | La Fase 1 se dividió: la base de temas va en la Fase 1 y el editor de Apariencia en la Fase 2 (ver §6). |

### 0.3 Cambios técnicos respecto a la propuesta (encontrados al construir)

Fase 2:

| Propuesta | Queda | Por qué |
|---|---|---|
| `menu_version` para el ETag | **`tenant_settings.catalog_version`** que sube un trigger | Cubre carta, adicionales, estaciones, salón y medios de pago (todo lo que baja el bootstrap) y no depende de que cada servicio se acuerde de subirla. |
| Tipos del cliente generados con `openapi-typescript` | **Pendiente**: tipos a mano en `pos-web/src/app/core/api/types.ts` | Con zod las respuestas no declaran su esquema en el OpenAPI (solo las entradas). Generarlos exige declarar el esquema de cada respuesta; lo propongo antes de la Fase 3, donde hay más rutas. |
| Pestaña "Frecuentes" del mesero | **El bootstrap ya trae `frequentProductIds`, vacío hasta la Fase 3** | Sale de las ventas de la semana y aún no hay pedidos; la pestaña aparece sola cuando llegue el dato. |
| Carta del celular con caché | **Copia en `localStorage` + ETag/304** (la carta del DEMO pesa ~40 kB) | Abre en ~170 ms tras recargar. IndexedDB y el service worker llegan con el offline completo (Fase 7). |
| Quitar un grupo de adicionales de un producto (borrar la fila) | **Se desactiva el vínculo** (`product_modifier_groups.is_active`) | `pos_app` no tiene `DELETE` en ninguna tabla. |

Fase 1:

| Propuesta | Queda | Por qué |
|---|---|---|
| Validar con class-validator | **zod** con `@Body({ schema })` de Nest 12 | Nest 12 lo trae integrado (sin clases duplicadas), el OpenAPI sale solo y evita la trampa de `@IsOptional()` que deja pasar `null`. Mismo estilo que la validación del `.env`. |
| `redact` de pino | **Logger propio sobre el de Nest** (`PosLogger`) | El `redact` de Nest solo oculta nombres exactos (se le escapaban `accessToken`, `passwordHash`, `customerPhone`) y no revisa el texto. El propio oculta por palabra del nombre del campo y limpia teléfonos, correos y tokens del texto. |
| Refresh tokens "en la base" | Esquema aparte **`pos_auth`** (sin datos de restaurantes) | Se usa antes de saber de qué restaurante es la persona. Cumple el contrato oficial de `@nestjs/authentication` (probado). |
| Caché de membresía de 30 s | **La persona se carga en cada petición** (una consulta, `pos.auth_principal`) | Más simple y los cambios (desactivar, rol, clave) son inmediatos. |
| Renovar sin cookie → 401 | **204 sin cuerpo** | Una visita nueva no es un error: así no ensucia la consola (Lighthouse buenas prácticas 100). Cookie inválida o reutilizada sigue siendo 401. |
| Todas las rutas en la raíz | **Prefijo `/api`** en todas (también health) | La web y la API comparten origen en producción; la cookie del refresh queda en `/api/auth`. El proxy de desarrollo ya no reescribe rutas. |

Fase 0:

| Propuesta | Queda | Por qué |
|---|---|---|
| Hash de claves con argon2id | **scrypt** con `PasswordHasher` de `@nestjs/authentication` | Paquete oficial de Nest 12, sin dependencias nativas, con comparación en tiempo constante (no revela qué usuarios existen) y rehash automático. La semilla ya guarda las claves en ese formato. |
| Logs con `nestjs-pino` | `ConsoleLogger` de Nest en JSON con `redact` | Nest 12 lo trae: JSON a stdout y ocultamiento de claves, tokens, teléfonos y direcciones, sin otra dependencia. |
| `date-fns-tz` | **Temporal** nativo de Node 26 | Sin librerías para la zona horaria. |
| Plantilla de base por archivo de prueba | Una base `pos_test` reiniciada al empezar + **un restaurante nuevo por prueba** | `pos_owner` no tiene `CREATEDB`. El propio aislamiento por restaurante separa los datos de cada prueba. |
| Esquema en `public` | Esquema **`pos`** (y `pos_meta` para el control de migraciones) | Permisos limpios: `pos_app` solo recibe `USAGE` en `pos` y nada en `pos_meta`. |
| Primera migración: plataforma, restaurantes, usuarios y configuración | **Además carta, salón, estaciones y medios de pago** | La semilla de la Fase 0 carga la carta real y el salón, y necesita esas tablas. Son tablas de catálogo sin lógica; sus pantallas siguen en la Fase 2. El inventario de ejemplo pasa a la Fase 5, junto con sus tablas. |

---

## 1. Inventario de funciones por rol

Leyenda de origen: **[R]** = está en el README · **[C]** = solo está en el código o en `docs/` (el README no lo menciona o está desactualizado; por ejemplo, dice 249 pruebas y la auditoría del 26-nov reporta 635).

### 1.1 Super administrador (`/super`)
- Crear restaurantes (nombre, razón social, NIT) y su primer administrador. [R]
- Activar o desactivar un restaurante. Desactivado, su personal pierde el acceso al instante y nada se borra. [R]
- Lista de restaurantes con número de usuarios y actividad. [C]
- **Modo soporte**: "Entrar (solo lectura)" con motivo obligatorio, 60 minutos, sin escribir nada, registrado en la auditoría. [R]
- No ve cocina, inventario ni ventas fuera del modo soporte. Solo lee la auditoría de plataforma. [R][C]

### 1.2 Administrador (`/admin`)
- **Resumen del negocio** por rango de fechas: ventas, medios de pago, gastos, nómina, flujo de caja, resultado (dice "+ domicilios" cuando aplica), vendidos sin receta, alertas. [R][C]
- **"En vivo"**: la vista de mesas del mesero, con todo el salón. [C]
- **Carta**: categorías (color, estación de cocina), productos, variantes con precio, "agotado" (86), activar o desactivar. [R]
- **Adicionales**: grupos de modificadores (mín./máx.), precio, qué insumo suman o quitan ("sin cebolla") y aviso de los que no tienen gramaje. [R]
- **Salón**: zonas y mesas (etiqueta, puestos, orden). [R]
- **Insumos**: unidad base (g/ml/und), unidad de compra con factor, costo promedio, rendimiento, mínimo, "no se controla", "es preparación", "bloquear si no hay", porción con nombre ("porción de pollo" = 200 g) y "precocido de" con rendimiento esperado. [R]
- **Recetas**: versiones (borrador → activa → archivada), sub-recetas con profundidad máxima y detección de ciclos, merma por línea, copiar receta, costo por plato. [R][C]
- **Inventario**: compras (con vencimiento por línea), merma, producir una preparación, precocinar (crudo → cocido con merma real y costo), conteo físico (rutina o contingencia), varianza, existencias, stock negativo en rojo, alertas de mínimo y de vencimiento, fallos de inventario por reconciliar. [R][C]
- **Gastos**: categorías, pagado de la caja o no, anulación con motivo. [R]
- **Personal y nómina**: empleados con valor por día, pago diario (uno por empleado y día), bonificación, adelantos y préstamos con saldo (libro), descuento del adelanto en el pago, anulación con motivo. [R]
- **Usuarios**: crea cajeros, meseros y cocina de SU restaurante, con usuario simple sin correo (`maria`); cambiar rol, desactivar, cambiar clave. [R]
- **Auditoría**: anulaciones por persona (platos, pedidos, pagos), cambios de medio de pago, ventas manuales y cambios de precios, roles y caja. [R][C]
- **Control**: descuentos por tipo (cortesía, empleado, promoción, otro) y quién los dio, ventas sin número de factura electrónica, insumos por vencer. [C]
- **Configuración**: tolerancias y base de caja, propina (on/off y %, máx. 10 %), impoconsumo (`inc_enabled`, tasa), comisiones por medio de pago, medios de pago, estaciones de cocina, tiempos de alerta de cocina (naranja/rojo), deshacer, tamaño de letra, "el cocinero puede marcar", valor de domicilio por defecto, QR on/off. [R][C]
- **Contingencia**: imprimir el formato de comanda y la carta con precios, cargar comandas de papel (`MANUAL`), corregirlas con motivo mientras el turno siga abierto, conteo rápido y varianza. [R]
- Además puede hacer todo lo del cajero: cobrar, aprobar descuadres (otro administrador; si es el único, con explicación más larga y auditoría). **No puede anular pedidos pagados.** [R][C]
- **Autorización en la caja**: el administrador escribe su usuario y clave en la pantalla de la cajera para una sola acción (anular, cambiar medio de pago, anular un plato ya en preparación), y queda a su nombre. [C]
- Banda de salud del sistema: sin estaciones de cocina, fallos de inventario pendientes. [C]

### 1.3 Cajero (`/caja`, `/domicilios`, `/contingencia`)
- **Abrir caja** con base entre el mínimo y el máximo configurados. Un solo turno abierto por sede. Sin caja abierta no entran pedidos, ni del mesero ni del QR. [R][C]
- **Cobrar**: parcial, dividido (por productos o en partes iguales), mixto, propina voluntaria con confirmación del cliente, efectivo con cambio y billetes rápidos ("Exacto", $20.000, $50.000…), referencia del pago electrónico, comisión del medio de pago. [R][C]
- **Descuento** con tipo y motivo (solo sin pagos previos); una cortesía total cierra el pedido. [C]
- Número de la factura electrónica emitida en el proveedor externo. [C]
- **Gastos y entradas/salidas de efectivo** con motivo. [R]
- **Cierre a ciegas**: primero muestra lo **electrónico** del turno (para cuadrar con el datáfono y Nequi), después pide el efectivo contado sin mostrar el esperado. Avisa desde la tolerancia de aviso y pasa a "pendiente de aprobación" desde la tolerancia máxima. Bloquea el cierre con pedidos sin cobrar y avisa si hay comandas sin "Salió". Un turno cerrado no se reabre. [R][C]
- **Informe X/Z** imprimible (80 mm) por medio: bruto, propinas, comisiones, neto, movimientos. [R]
- **Domicilios**: teléfono (autocompleta el cliente conocido al escribir 10 dígitos), dirección, referencia, valor del domicilio, despachar con domiciliario (lo saca de cocina), entregado o devuelto, tablero con lo de cada domiciliario. [C]
- Abre la **cocina** en otra pestaña o en ventana independiente para el segundo monitor, y puede activar la campana. [R]
- Marca "Salió". [R]

### 1.4 Mesero (`/mesas`, `/pedido/*`, `/cola`, `/qr`)
- Mesas por zona con su estado (libre, ocupada, pidió la cuenta) y quién atiende. [R]
- **Tomar pedido**: mesa, para llevar o domicilio. Un toque agrega un producto sin opciones obligatorias; "+ adic." abre los adicionales; notas por línea. [R][C]
- **Nunca envía precios. Clave de idempotencia por envío.** [R]
- **Sin WiFi**: carta y mesas en caché; el pedido se guarda primero en el teléfono (IndexedDB) y se envía solo; un "agregar" espera a que exista su pedido. Cabecera con "Todo enviado" (verde), "N enviando" (ámbar) o "N con error" (rojo); reintentar o descartar. [R]
- Aviso de insumo agotado (no bloquea, salvo un insumo marcado "bloquear"). [R]
- Agregar productos, pedir la cuenta, imprimir la precuenta. [R]
- **Mover** de mesa, **unir** mesas (varias mesas, un pedido) o **unir pedidos**, reasignar mesero, anular un plato (antes de prepararlo devuelve inventario; después cuenta como merma). [R][C]
- **Cola "qué llevar"**: comandas listas por mesa; marca "Salió" solo en sus mesas. [R][C]
- **Bandeja QR**: aviso "🔔 Mesa 7 pidió" con sonido; reclamar (reserva de 2 min), revisar o editar con el cliente, validar (crea el pedido o lo suma) o rechazar con motivo. [C]
- No ve dinero de otros ni la administración. [R]

### 1.5 Cocina (`/kds`)
- Comandas por estación, en tiempo real (con sondeo de respaldo cada 20 s), sin precios, teléfonos ni direcciones. [R][C]
- Colores por tiempo de espera (naranja y rojo configurables), campana con desbloqueo de audio por ventana, densidad (S/M/L/XL), columnas según el ancho, nombre de la mesa en hasta 2 líneas, categoría junto al producto ("PICADAS · CON TODO"). [R][C]
- Comanda modificada después de enviada (anulación) con confirmación "visto". [C]
- Por defecto **solo mira**. Si el administrador lo activa: marcar platos y comandas, con deshacer y "recuperar" dentro de una ventana de tiempo. [R]
- Corrige la diferencia entre el reloj del monitor y el del servidor. [C]

### 1.6 Cliente por QR (`/m/…`, sin login) [C]
- Un QR por local (rotable o revocable), carta sin costos, carrito local, variantes y adicionales, mesa obligatoria, envío idempotente, estado en vivo ("revisando", "validado", "rechazado: motivo"), caducidad (20 min), tope de pendientes por IP, bloqueo por abuso, nada de datos personales (IP como huella HMAC). Con la caja cerrada no recibe.

### 1.7 Transversal
- Multi-restaurante con `tenant_id` y FKs compuestas `(id, tenant_id)`; sedes (`branches`) en el esquema. [R]
- Nada se borra: anular con motivo; libros inmutables (inventario, auditoría, adelantos, eventos del pedido). [R]
- Numeración por sede (pedido, turno). [C]
- Invariantes del negocio (`app.check_invariants`) verificadas cada noche; respaldo cifrado con prueba de restauración. [R]
- Registro de errores del navegador. Purga de claves de idempotencia de más de 30 días. [C]
- Exportar a CSV. [C]
- Campos DIAN en `tenants` (resolución, rangos) **sin uso** todavía. [C]

### 1.8 Lo que está mal resuelto, lento, duplicado o complicado (y cómo lo haría)

| # | Problema en la versión actual | Evidencia | Cómo lo resuelvo en v2 |
|---|---|---|---|
| P1 | **La lógica del negocio son ~10.000 líneas de PL/pgSQL repartidas en 30 migraciones**, y hay funciones redefinidas hasta 5 veces (`rpc_apply_discount` ×5, `recalc_paid` ×4, `fire_items` ×3…). Para saber qué hace hoy una función hay que encontrar su última versión. | `grep "create or replace function"` | Las reglas viven en **servicios de Nest** (un archivo por caso de uso), con pruebas unitarias. Postgres guarda solo lo que debe ser atómico o inviolable (§2.3). |
| P2 | **Rol y restaurante se recalculan en cada llamada**: `current_tenant_id()` y `my_role()` consultan `user_tenants` y `platform_support_sessions` varias veces por RPC. Por RLS por fila, listar pedidos costaba 3-8 s (arreglado en 0020). | `0016`, `0020` | Se resuelven **una vez por petición** desde el JWT y una caché de membresía de 30 s, que se invalida al cambiar el rol. RLS queda como segunda barrera, con un `set_config` por transacción y sin funciones por fila. |
| P3 | **El estado de la mesa se guarda aparte y se sincroniza a mano** con triggers y funciones (`occupy_table`, `sync_joined_tables`, `release_joined_tables`, `reoccupy_joined_tables`, `guard_table_status`). Las mesas unidas van en un arreglo `extra_table_ids uuid[]`, que no admite FK. | `0009`, `0013`, `0022`, `0026` | **Ocupación derivada**: una mesa está ocupada si tiene un pedido abierto en la tabla `order_tables (order_id, table_id, is_primary)`, y un índice único parcial impide abrir dos pedidos en la misma mesa. "Pidió la cuenta" es un dato del pedido (`bill_requested_at`). Sin triggers de sincronía. |
| P4 | **La regla "el pedido queda pagado" está copiada 3 veces** en `recalc_paid` (`paid >= total and (total > 0 or exists ítems)`), y los totales se recalculan en dos funciones distintas. | `0028` | **Una sola función pura** `calcularTotales(pedido)` en Nest, probada con miles de casos aleatorios (property-based), más `CHECK` en la base como red de seguridad. |
| P5 | **Copias que se desactualizan**: `kitchen_tickets` guarda `table_label`, `waiter_name` y `order_number`, y hay funciones (`refresh_order_labels`, `ticket_label_joined`) para refrescarlos al mover o unir mesas. | `0009`, `0022` | Solo se copia lo que **debe** quedar como foto de la venta (nombre, categoría y precio del producto). El rótulo de la mesa y el mesero se leen con un `join` al armar el evento de cocina. |
| P6 | **La cocina recarga el tablero completo** (una consulta pesada) con cada cambio de Realtime, más sondeo cada 20 s. | `useKdsBoard.ts` | El WebSocket manda **solo el cambio** (comanda nueva, plato listo, salió) con número de versión. Si falta una versión o se reconecta, pide la foto completa una vez. |
| P7 | **Usuarios con correo falso** (`maria@usuarios.pos`) para encajar en Supabase Auth. | `admin-users/index.ts` | Tabla propia `users` con `username`; el correo es opcional. |
| P8 | **Autorización del admin en la caja** abriendo una segunda sesión de Supabase en el navegador. | `adminAuthorization.tsx` | Endpoint de **autorización puntual**: el admin escribe su clave y la API emite un permiso de un solo uso, válido 2 minutos, solo para esa acción y ese recurso, y lo registra en la auditoría. |
| P9 | **Dos cachés offline distintas**: React Query persistido en `localStorage` (síncrono, límite de ~5 MB, bloquea la pantalla al guardar) y Dexie para la cola. | `main.tsx` | **Todo en IndexedDB** (carta, mesas, tema y cola) y un solo servicio de sincronización. |
| P10 | **Dos pestañas pueden vaciar la cola a la vez** (el `flushing` es por pestaña). La clave evita el duplicado, pero se duplican peticiones y estados. | `outbox.ts` | **Web Locks API** (`navigator.locks`): una sola pestaña envía. |
| P11 | **Service worker escrito a mano.** | `public/sw.js` | `@angular/service-worker` (ngsw): precarga del shell, chunks por rol bajo demanda, actualizaciones con aviso de "hay versión nueva". |
| P12 | **316 clases de color fijas** (`bg-red-600`, `text-slate-500`…), marca naranja fija y sin modo oscuro. | `grep` en `src/` | Solo **tokens semánticos** (`--color-primary`, `--color-danger`…). Paleta por restaurante, modo claro y oscuro. Una regla de lint prohíbe colores fijos (§4.6). |
| P13 | **Pantallas enormes** que mezclan datos, reglas y vista (`KdsPage` 599 líneas, `OrderComposerPage` 503, `ContingenciaPage` 500). | `wc -l` | Componentes de presentación pequeños + un *store* con signals por pantalla. Límite orientativo de 200 líneas por componente. |
| P14 | **Pedido con dos estados mezclados**: `status` (OPEN/SENT/CLOSED/VOIDED) y `payment_status` (UNPAID/PARTIAL/PAID/REFUNDED). OPEN y SENT casi no se distinguen y REFUNDED no se usa. | `0003` | `orders.status`: `OPEN` · `CLOSED` · `VOIDED`. El estado de pago se calcula (`paid_cop` vs `total_cop`). El estado de cocina vive en las comandas. |
| P15 | **Informes armados como un JSON gigante** dentro de una función SQL (`rpc_business_report`, ×3 versiones). | `0007`, `0026` | Consultas SQL legibles en `ReportsModule`, con índices pensados para ellas, más un **resumen por turno** guardado al cerrar caja (el histórico no se recalcula). |
| P16 | **Auditoría por triggers genéricos** sobre filas completas: crecía 5-8 filas por pedido (recortado en 0018) y es difícil de leer para el admin. | `0001`, `0018` | **Eventos de auditoría con significado** ("Cambió el precio de PERRO SENCILLO de $8.000 a $9.000", con motivo y quién), escritos por el servicio en la misma transacción. Los triggers quedan solo para impedir `UPDATE` y `DELETE` en los libros. |
| P17 | Rol `KDS_DEVICE` definido en la base sin uso claro en la interfaz; columnas DIAN sin usar. | `0001` | Rol **"Pantalla de cocina"** real: un dispositivo vinculado con un código, sin usuario ni clave. Lo fiscal (DIAN): solo se anota el número de la factura externa (decisión 9). |
| P18 | **Tres despliegues** (Pages, migraciones, Edge Functions) y respaldo por GitHub Actions contra la nube. | README | Un solo backend. Respaldo local con `pg_dump` y prueba de restauración (Fase 7). |
| P19 | El README está desactualizado (QR, domicilios y cola no aparecen; número de pruebas). | README vs `docs/` | Un README por proyecto, que se actualiza en cada fase como parte de "terminado". |

Lo que **está bien resuelto y se conserva** (son decisiones que cuestan aprender): el cliente nunca manda precios; claves de idempotencia con la respuesta guardada; libro de inventario inmutable con `balance_after`; stock negativo que avisa sin bloquear (salvo "bloquear si no hay"); el inventario nunca impide vender (los fallos van a `inventory_failures`); cierre a ciegas con lo electrónico primero; turno cerrado que no se reabre; FKs compuestas por restaurante; anular con motivo en vez de borrar; la categoría guardada en la línea; sin caja abierta no hay pedidos; el QR crea una *solicitud*, no un pedido.

---

## 2. Arquitectura propuesta

### 2.1 Vista general

```
 Celular mesero ─┐                         ┌──────────────── NestJS (un proceso) ───────────────┐
 PC caja ────────┤  HTTPS (REST + JSON)    │  Guards: JWT → Contexto (tenant, rol, sede)        │
 Monitor cocina ─┼────────────────────────▶│  Módulos por dominio → servicios → repositorios    │
 Admin ──────────┤  WebSocket (socket.io)  │  Gateway tiempo real (salas por restaurante)       │
 Cliente QR ─────┘◀────────────────────────│  Eventos de dominio → se emiten DESPUÉS del commit │
                                           └───────────────┬────────────────────────────────────┘
   Angular PWA (ngsw + IndexedDB)                          │ pg (pool)
                                           ┌───────────────▼──────────────────┐
                                           │ PostgreSQL 16 · America/Bogota   │
                                           │ CHECKs, FKs compuestas, RLS,     │
                                           │ libros inmutables, 3-4 funciones │
                                           └──────────────────────────────────┘
```

Es un **monolito modular**: un backend, una base y módulos con fronteras claras. Para un restaurante (o unos pocos) es lo más simple de operar.

### 2.2 NestJS

**Módulos por dominio** (cada uno con controller, servicio(s), repositorio y DTOs):

| Módulo | Responsabilidad |
|---|---|
| `core` | Config validada, base de datos y transacciones, contexto de la petición, errores, logs, idempotencia, dinero y fechas. |
| `auth` | Login, refresh, logout, cambio de clave, autorización puntual del admin, modo soporte. |
| `platform` | Super admin: restaurantes, sus administradores y el modo soporte. |
| `tenants` | Configuración del restaurante, sedes y **apariencia (tema)**. |
| `users` | Personal del restaurante, roles y dispositivos de cocina. |
| `menu` | Categorías, productos, variantes, adicionales y disponibilidad. |
| `floor` | Zonas, mesas y su ocupación (derivada). |
| `orders` | Crear, agregar, anular, mover, unir, pedir cuenta, descuentos. |
| `kitchen` | Estaciones, comandas, "Salió", tablero. |
| `cash` | Turnos, pagos, movimientos, cierre a ciegas, aprobación, informes X/Z. |
| `inventory` | Insumos, recetas, libro de movimientos, compras, merma, producción, precocción, conteos, varianza. |
| `expenses` | Gastos y categorías. |
| `payroll` | Empleados, pagos diarios, adelantos y préstamos. |
| `reports` | Resumen, control, anulaciones, ventas manuales, cocina. |
| `audit` | Registro y consulta de la auditoría. |
| `contingency` | Carga de comandas de papel. |
| `delivery` | Domicilios (si entra en el alcance). |
| `qr` | Carta pública y solicitudes (si entra en el alcance). |
| `realtime` | Gateway socket.io, salas y publicación de eventos. |

Los módulos se comunican por **servicios exportados** (llamada directa dentro de la misma transacción cuando debe ser atómico: `orders` → `inventory.descontar(...)`) y por **eventos de dominio** cuando no (`orders` publica `ComandaEnviada` → `realtime` avisa a cocina). Regla verificada con `eslint-plugin-boundaries`: un módulo no importa los repositorios de otro.

**Acceso a datos: Drizzle ORM** (aprobado), registrado con `@nestjs/drizzle`.
- El SQL se ve como SQL (`select … for update`, `on conflict`, índices parciales, CTE) y está tipado de punta a punta.
- El esquema en TypeScript es la **única fuente** de tipos y migraciones; `drizzle-kit generate` produce **archivos SQL legibles** que se revisan y se versionan. Triggers, RLS y funciones van en migraciones SQL escritas a mano en la misma carpeta.
- Sin magia de entidades: sin *lazy loading* ni cascadas sorpresa, y `bigint` como `number`.
- Alternativa: TypeORM (lo conoces). Funciona, pero sus migraciones autogeneradas y el manejo de `bigint`/`numeric` como texto dan más trabajo en un sistema de dinero e inventario.

**Transacciones**: un helper `db.tx(ctx, async (tx) => …)` que abre la transacción, hace `set_config('app.tenant_id', …, true)` para RLS y reintenta una vez ante `serialization_failure` o `deadlock`. Los bloqueos se toman **en orden fijo** (pedido → mesa → stock por `ingredient_id` ascendente), como ya hace la versión actual.

**Validación de DTOs**: `class-validator` + `class-transformer` (lo usas) con `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`. Límites explícitos (líneas ≤ 60, cantidad 1-99, textos acotados). `@nestjs/swagger` con el plugin del CLI genera el **OpenAPI**, y de ahí salen los tipos del cliente Angular (`openapi-typescript`), así front y back no se desalinean.

**Errores**: una clase `ErrorNegocio(code, mensaje, http)` con códigos estables (`CAJA_CERRADA`, `MESA_OCUPADA`, `PRODUCTO_NO_DISPONIBLE`, `PAGO_SUPERA_SALDO`…) y **mensaje en español sencillo**. Un filtro global traduce:
- `ErrorNegocio` → 409/422 `{ code, message, details }`
- errores de Postgres (`23505` único, `23514` check, `40001` serialización) → mensaje claro, sin detalles internos
- todo lo demás → 500 con `requestId`, nunca la traza.
El front decide con `code` (por ejemplo, `MESA_OCUPADA` ofrece "ir al pedido #123").

**Logs**: `ConsoleLogger` de Nest en JSON (en producción) con `redact`: claves, PIN, tokens, cookies, teléfonos y direcciones se ocultan. Cada petición lleva `X-Request-Id`, que vuelve en los errores. Desde la Fase 1 también `tenantId` y `userId`. Las consultas de más de 200 ms se registrarán como advertencia.

**Configuración**: `@nestjs/config` con un esquema **zod** que valida el entorno al arrancar (si falta algo, no arranca). El `.env` se carga con `--env-file` (scripts de npm). Sin secretos en el repositorio.

### 2.3 Base de datos

**Qué queda en Postgres** (lo que debe ser atómico o inviolable aunque falle el código):
1. **Restricciones**: `CHECK` de totales (`total = subtotal − descuento + impuesto + propina + domicilio`, `línea = (precio + adicionales) × cantidad`, `neto = bruto − comisión`), FKs compuestas `(id, tenant_id)`, únicos parciales (una caja abierta por sede, una mesa en un solo pedido abierto, un pago de nómina por empleado y día).
2. **Libros inmutables**: un trigger `deny_mutation` impide `UPDATE` y `DELETE` en `inventory_movements`, `audit_events`, `order_events`, `employee_advance_movements`, `cash_movements` y `cook_batches`.
3. **`inv_apply_movement(...)`**: inserta el movimiento y actualiza `inventory_stock` en una sola sentencia, con el saldo resultante. Es el camino caliente y debe ser indivisible.
4. **`next_doc_number(...)`**: numeración por sede sin huecos por concurrencia.
5. **`check_invariants()`**: devuelve las filas que no cuadran (stock ≠ suma del libro, pagado ≠ suma de pagos, etc.). La usan las pruebas, el simulador y el chequeo nocturno.
6. **RLS** en las tablas operativas con `tenant_id = current_setting('app.tenant_id')::uuid`, como segunda barrera. Sin funciones por fila.

**Qué va en Nest**: permisos, precios, cálculo de totales e impuesto, explosión de recetas, reglas de caja (tolerancias, aprobación, cierre a ciegas), anulaciones, mesas, informes y auditoría con significado. Son reglas que cambian y deben probarse sin base.

**Dinero (COP)**
- Columnas `bigint` en **pesos enteros** (`*_cop`); el COP no usa centavos en la práctica.
- En TypeScript, `number` entero (exacto hasta 9 × 10¹⁵). El driver `pg` se configura para convertir `int8` a `number`, con un control que falla si llega algo no entero.
- **Porcentajes en puntos básicos** (`inc_rate_bp = 800` = 8,00 %, `fee_bp`, `tip_bp`): sin decimales flotantes.
- **Una sola función de redondeo** `redondearPesos(numerador, denominador)` (mitad hacia arriba) en `core/money.ts`, usada para impoconsumo incluido en el precio (`base × tasa / (10000 + tasa)`), comisión y propina sugerida. Se prueba que *suma de partes = total* en división por partes iguales: los pesos sobrantes van a la primera cuota.

**Cantidades de inventario**: `bigint` en **milésimas de la unidad base** (`qty_milli`: 200 g = 200.000). Así las sumas son exactas y la regla "stock = suma del libro" se cumple al peso. Los costos por unidad usan `numeric(18,6)` y `decimal.js-light` solo en el módulo de costos; el resultado se redondea a pesos al final.

**Zona horaria**: todo `timestamptz` (UTC por dentro). `tenants.timezone = 'America/Bogota'`. El "día de negocio" se calcula con funciones únicas en Nest usando **Temporal** (nativo de Node 26), y en SQL con rangos `[desde, hasta)` en UTC; las sesiones de la API van en UTC. La unidad contable de caja es el **turno**, no el día calendario, así un turno que cruza la medianoche no se parte.

**IDs**: `uuid` **v7** generados en Nest (ordenados en el tiempo: índices más compactos y paginación por id). Las secuencias legibles (pedido #, turno #) siguen aparte.

### 2.4 Tiempo real (WebSockets en Nest)

- `@nestjs/websockets` + **socket.io** (lo conoces; reconexión y salas incluidas).
- **Autenticación en el handshake** con el JWT. El servidor mete al socket en sus salas **según el token**; el cliente nunca elige el restaurante.
- **Salas**: `t:{tenant}:cocina` (y `t:{tenant}:cocina:{estación}`), `t:{tenant}:salon` (mesas, cola del mesero), `t:{tenant}:caja` (turno, pedidos por cobrar, domicilios), `t:{tenant}:qr` (solicitudes), `t:{tenant}:admin` (alertas) y `t:{tenant}:u:{user}` (mensajes a una persona).
- **Eventos con versión**: cada evento lleva `rev`, una secuencia por restaurante. Si el cliente ve un salto (`rev` 41 → 43) o se reconecta, pide la foto completa (`GET /kitchen/board?since=`). Así no hace falta sondear cada 20 s; queda un sondeo de 60 s solo si el socket está caído.
- **Se publica después del `COMMIT`** (nunca un evento de algo que se revirtió).
- La **cocina** recibe datos sin precios, teléfonos ni direcciones (DTO propio).
- Hora del servidor en cada evento para corregir el reloj del monitor.
- Hoy un solo proceso. Si algún día hay varios, se agrega el adaptador de Redis sin cambiar el código de los módulos.

### 2.5 Angular

- **Angular 22**: standalone en todo, **zoneless y OnPush por defecto**, **signals** para el estado, `@Service` para servicios y **Signal Forms** para formularios nuevos; `computed` para derivados (total del carrito, color por espera); `httpResource`/`resource` para lecturas simples.
- **Stores por funcionalidad** como servicios con signals (sin NgRx: menos código y suficiente para este tamaño).
- **Lazy loading por rol**: `/mesero`, `/caja`, `/cocina`, `/admin` y `/super` son grupos de rutas separados (`loadChildren`). El celular del mesero descarga solo lo suyo. La carta del cliente QR es una **segunda aplicación** del mismo workspace (ultraligera, sin login).
- **Guards**: `authGuard` (sesión), `roleGuard(['CAJERO','ADMIN'])`, `tenantActiveGuard` y `supportReadOnly` (oculta y bloquea acciones en modo soporte).
- **Interceptores**: `auth` (pone el token, renueva con refresh una sola vez si hay 401 concurrentes), `errors` (traduce `code` a un mensaje y un toast), `requestId` y `offline` (marca la petición como "sin red").
- **PWA**: `@angular/service-worker` (ngsw): el shell y el chunk del rol quedan precargados, la carta y las mesas como `dataGroups` con estrategia *freshness* y respaldo en caché, y aviso de "nueva versión, recargar" sin cortar un pedido a medias.
- **Offline**: IndexedDB con **Dexie** (pequeño y probado en la versión actual) para la cola de envío, la carta, las mesas, el tema y la configuración. Un solo `SyncService` con *backoff* y Web Locks. Background Sync donde exista (Chrome Android), sin depender de él.
- **Librería de UI**: **Tailwind CSS 4 + Angular CDK** (diálogos, overlays, foco atrapado, a11y, arrastrar y soltar para el plano del salón) y un **kit propio pequeño** (`ui/`): botón, hoja inferior, diálogo, teclado numérico, campo de dinero, toast, estado vacío, insignia de estado, paso a paso. Iconos con `lucide-angular` (solo se incluyen los usados). No propongo Angular Material ni PrimeNG: pesan más, el tema por restaurante con *tokens* es más fácil con Tailwind + CSS variables, y los botones grandes de una mano se diseñan mejor a medida (decisión 4).
- **Formularios**: *reactive forms* tipados (o *signal forms* si la versión del proyecto los trae estables), con mensajes en español por campo.

### 2.6 Seguridad base (desde el día 1)

- **Login** con usuario y clave; hash **scrypt** con `PasswordHasher` de `@nestjs/authentication` (comparación en tiempo constante); límite de intentos por usuario e IP (`@nestjs/throttler`) y bloqueo temporal.
- **Tokens**: *access* JWT de 15 min (en memoria) y *refresh* rotatorio de 14 h, el turno largo (cookie `httpOnly`, `SameSite=Strict`, `Secure` en producción), guardado como hash en `user_sessions` y revocable. Si el refresh se reusa, se revoca toda la sesión.
- **En cada petición**: `JwtAuthGuard` global → `TenantContextGuard` comprueba la membresía activa, el restaurante activo y `token_version` (caché de 30 s; al cambiar rol o desactivar se sube la versión y el acceso cae de inmediato) → `RolesGuard` con `@Roles()`.
- **`tenant_id` en toda tabla operativa**, tomado **siempre del contexto**, nunca del cuerpo de la petición. Los repositorios exigen el contexto como primer argumento. RLS como segunda barrera.
- **Modo soporte**: un token especial con `support: true` y 60 min; un guard global rechaza todo lo que no sea `GET`. Entrar y salir quedan en la auditoría.
- **Autorización puntual del admin** (P8): con su **PIN de 4 a 6 dígitos** (o su clave completa); límite de intentos por administrador y bloqueo temporal (por ejemplo 5 fallos → 15 min). Emite un permiso firmado, de un solo uso (`jti` registrado), 2 min, atado a la acción y al recurso.
- **Dispositivo de cocina**: código de vinculación de 6 dígitos que da un token de rol `PANTALLA_COCINA` (solo lectura del tablero).
- Helmet, CORS solo a los orígenes configurados, límite de tamaño del cuerpo (64 KB; QR 16 KB) y sin `anon` en la base.

### 2.7 Rendimiento (más rápido que la versión actual)

| Área | Medida | Meta |
|---|---|---|
| Carga inicial mesero | Chunk por rol, zoneless (sin zone.js), iconos sueltos, sin librería de UI pesada, fuentes del sistema, `@defer` para hojas poco usadas | JS inicial ≤ 150 KB gzip (mesero); carta QR ≤ 80 KB |
| Arranques siguientes | ngsw precarga; carta y mesas desde IndexedDB al instante y se refrescan detrás | Pantalla útil < 1 s en un celular medio |
| Peticiones | **Un endpoint de arranque por rol** (`GET /bootstrap/mesero`: carta + mesas + configuración + tema en una sola respuesta, con `ETag`); la carta con versión (`menu_version`) y 304 si no cambió | 1 petición al abrir en vez de 5-7 |
| Cocina | Deltas por WebSocket en vez de recargar todo el tablero | Sin la consulta pesada por evento |
| Consultas | Contexto resuelto una vez por petición; sin RLS por fila con funciones; índices parciales para lo "abierto" (`orders where status='OPEN'`, `kitchen_tickets where delivered_at is null`); índices `(tenant_id, created_at)` para informes; resumen por turno guardado al cierre | p95 de API < 100 ms en local con 1.000 pedidos/día |
| Escritura de pedido | Inserciones por lote (todas las líneas en un `insert`), explosión de recetas en memoria con la receta en caché por restaurante (se invalida al activar una versión) | p95 crear pedido < 80 ms |
| Prueba | Script de carga (k6 o autocannon) desde la Fase 3 | Medido, no supuesto |

---

## 3. Estructura de carpetas

### 3.1 NestJS (`Restaurant/pos-api`)

```
src/
  main.ts                     # arranque: logger JSON, CORS, límite de cuerpo; swagger y helmet desde la Fase 1
  app.setup.ts                # lo que comparten main.ts y las pruebas
  app.module.ts
  core/
    config/                   # esquema del .env
    db/                       # conexión, inTenant() (RLS), chequeo del rol, schema drizzle (por dominio)
    context/                  # request id; desde la Fase 1 el contexto (tenant, sede, usuario, rol, soporte)
    auth/guards/              # jwt, tenant-context, roles, support-read-only
    errors/                   # ErrorNegocio, códigos, filtro global
    idempotency/              # servicio + decorador @Idempotente()
    money/                    # redondeo, impoconsumo, comisión, dividir
    time/                     # día de negocio, zona horaria
    events/                   # bus de dominio "después del commit"
    audit/                    # AuditService (eventos con significado)
  modules/
    auth/ platform/ tenants/ users/ menu/ floor/ orders/ kitchen/ cash/
    inventory/ expenses/ payroll/ reports/ contingency/ delivery/ qr/ realtime/
      <modulo>/
        <modulo>.module.ts
        <modulo>.controller.ts
        dto/                  # entrada/salida (class-validator + swagger)
        <caso-de-uso>.service.ts
        <modulo>.repository.ts
        <modulo>.rules.ts     # reglas puras (sin base) → pruebas unitarias
        <modulo>.spec.ts
db/
  migrations/                 # SQL generado (drizzle-kit) + SQL a mano (triggers, RLS, funciones)
  seeds/                      # semilla DEMO + carta del Excel (carta-original.xlsx → carta.json)
  tools/                      # migrar y reiniciar (solo bases locales pos_dev/pos_test)
test/
  *.int-spec.ts               # contra pos_test: rol de conexión, RLS, semilla, HTTP; luego dinero,
                              # inventario, idempotencia, concurrencia y aislamiento por fase
scripts/
  importar-carta-excel.ts     # reemplaza excel_to_menu_seed.py
  simular-dia.ts              # simulador + auditor independiente
  check-invariants.ts
  backup.sh / restore-check.sh
```

### 3.2 Angular (`Restaurant/pos-web`)

```
src/app/
  app.config.ts  app.routes.ts       # rutas por rol con loadChildren
  core/
    api/                             # cliente HTTP tipado (tipos generados del OpenAPI)
    auth/                            # AuthStore, guards, interceptores
    realtime/                        # SocketService (salas, rev, reconexión)
    offline/                         # db (Dexie), SyncService (cola), caché de arranque
    theme/                           # ThemeService, tokens, generador de tonos, contraste
    errors/                          # mapa code → mensaje, toasts
    format/                          # pesos, fechas Bogotá, gramos
  ui/                                # kit propio: button, sheet, dialog, numpad, money-input,
                                     # toast, empty-state, status-badge, stepper, page-header
  shell/                             # layout por rol, barra de estado (envío/conexión/caja)
  features/
    mesero/   mesas · pedido (armar) · detalle · cola · qr-bandeja
    caja/     cobrar · turno · cierre (asistente) · movimientos · domicilios · contingencia
    cocina/   tablero · ajustes de pantalla
    admin/    resumen · carta · adicionales · salon · insumos · recetas · inventario · gastos
              personal · usuarios · auditoria · control · configuracion · apariencia
    super/    restaurantes · soporte
projects/carta-qr/                   # segunda app: carta del cliente (si entra en el alcance)
```

Regla de dependencias (lint): `features → ui, core`; una feature no importa otra feature; `ui` no conoce la API.

---

## 4. Esquema de base de datos propuesto

Convenciones: `uuid` v7, `tenant_id` en toda tabla operativa, FKs compuestas `(x_id, tenant_id)`, `created_at timestamptz`, dinero `*_cop bigint`, cantidades `*_milli bigint`, porcentajes `*_bp int`, nada se borra (`is_active` o `voided_at` + `void_reason` + `voided_by`).

### 4.1 Plataforma, identidad y configuración
| Tabla | Columnas clave |
|---|---|
| `tenants` | id, name, legal_name, nit, timezone, currency, is_active, menu_version |
| `branches` | id, tenant_id, code, name, address, is_active |
| `users` | id, username (único), email?, full_name, password_hash (scrypt), pin_hash (admin), pin_failed_attempts, pin_locked_until, is_platform_admin, token_version, is_active, must_change_password |
| `memberships` | user_id, tenant_id, branch_id, role (`ADMIN`,`CAJERO`,`MESERO`,`COCINA`), is_active · único: una membresía activa por usuario |
| `kitchen_devices` | id, tenant_id, branch_id, name, station_id?, token_hash, paired_at, revoked_at |
| `user_sessions` | id, user_id, refresh_hash, device, expires_at, revoked_at |
| `support_sessions` | id, user_id, tenant_id, reason, started_at, expires_at, ended_at |
| `tenant_settings` | tenant_id, caja (float_min/max, warn/max tolerancia, block_close_with_open_orders), propina (enabled, tip_bp ≤ 1000), impoconsumo (inc_enabled, inc_rate_bp), cocina (delayed_min, late_min, bell, undo_sec, recall_min, density, cook_can_mark), inventario (deplete_on, max_recipe_depth), domicilio (fee_default_cop), qr (enabled, ttl_min, max_pending) |
| `tenant_themes` | tenant_id, preset, mode_default (`light`/`dark`/`system`), tokens_light jsonb, tokens_dark jsonb, version, updated_by |
| `idempotency_keys` | tenant_id, key, operation, request_hash, response jsonb, created_at · PK (tenant_id, key) |
| `doc_sequences` | tenant_id, branch_id, doc_type, next_value |

### 4.2 Carta y salón
| Tabla | Columnas clave |
|---|---|
| `menu_categories` | id, tenant_id, name, color_token?, station_id?, sort, is_active |
| `products` | id, tenant_id, category_id, name, description, sort, is_active, is_sold_out |
| `product_variants` | id, tenant_id, product_id, name, price_cop, sort, is_active |
| `modifier_groups` / `modifiers` / `product_modifier_groups` | como hoy (min/max, price_delta_cop) |
| `modifier_inventory_actions` | modifier_id, ingredient_id, action (`ADD`/`REMOVE`), qty_milli |
| `zones` | id, tenant_id, branch_id, name, sort, is_active |
| `dining_tables` | id, tenant_id, branch_id, zone_id, label, seats, sort, is_active, pos_x?, pos_y? (plano opcional) — **sin estado guardado** |

### 4.3 Pedidos y cocina
| Tabla | Columnas clave |
|---|---|
| `orders` | id, tenant_id, branch_id, number, type (`MESA`/`LLEVAR`/`DOMICILIO`), source (`APP`/`MANUAL`/`QR`), status (`OPEN`/`CLOSED`/`VOIDED`), waiter_id, customer_name, guests, notes, gross_cop, discount_cop, discount_kind, discount_reason, tax_cop, tip_cop, delivery_fee_cop, total_cop, paid_cop, bill_requested_at, invoice_ref, paper_ref, opened_at, closed_at, voided_* · CHECK de totales |
| `order_tables` | order_id, table_id, tenant_id, is_primary, is_open · **único parcial (table_id) where is_open** |
| `order_lines` | id, tenant_id, order_id, ticket_id, variant_id, product_name, variant_name, category_name, qty, unit_price_cop, modifiers_cop, line_total_cop, notes, status (`PENDIENTE`/`PREPARANDO`/`LISTO`/`ENTREGADO`/`ANULADO`), fired_at, ready_at, delivered_at, voided_*, voided_after_start |
| `order_line_modifiers` | order_line_id, modifier_id, name, price_delta_cop |
| `order_events` | id, tenant_id, order_id, type, payload, actor_id, at (inmutable) |
| `kitchen_stations` | id, tenant_id, branch_id, name, sort, is_active |
| `kitchen_tickets` | id, tenant_id, branch_id, order_id, station_id, status, fired_at, ready_at, delivered_at, delivered_by, modified_at, acknowledged_at · índice parcial "activas" |
| `order_deliveries` | order_id, phone, address, reference, rider_name, status, dispatched_at, delivered_at (si entra) |
| `delivery_customers` | tenant_id, phone, last_name, last_address, last_reference (autocompletar; si entra) |

### 4.4 Caja
| Tabla | Columnas clave |
|---|---|
| `payment_methods` | id, tenant_id, name, is_cash (inmutable si tiene pagos), fee_bp, sort, is_active |
| `cash_shifts` | id, tenant_id, branch_id, number, status (`OPEN`/`PENDIENTE_APROBACION`/`CLOSED`), opened_by/at, opening_float_cop, closed_by/at, counted_cash_cop, expected_cash_cop, difference_cop, close_notes, approved_by/at, approval_notes · único parcial: un `OPEN` por sede |
| `cash_counts` | shift_id, denomination_cop, qty (conteo por billete y moneda del asistente) |
| `payments` | id, tenant_id, order_id, shift_id, method_id, amount_cop, tip_cop, fee_cop, net_cop, tendered_cop, change_cop, reference, created_by, voided_*, replaced_by_id (cambio de medio) |
| `payment_allocations` | payment_id, order_line_id, qty (opcional: "cada quien paga lo suyo") |
| `cash_movements` | id, tenant_id, shift_id, direction, amount_cop, reason, source (`MANUAL`/`GASTO`/`NOMINA`/`ADELANTO`), source_id (inmutable) |
| `shift_summaries` | shift_id, por medio de pago y totales, guardado al cerrar (para informes rápidos) |
| `action_grants` | jti, tenant_id, granted_by (admin), requested_by, action, resource_id, expires_at, used_at |

### 4.5 Inventario
| Tabla | Columnas clave |
|---|---|
| `ingredients` | id, tenant_id, name, base_unit (`g`/`ml`/`und`), purchase_unit_name, purchase_factor_milli, avg_cost_per_base (numeric), par_level_milli, is_tracked, is_preparation, block_on_out, portion_name, portion_milli, cooked_from_id, expected_yield_bp, is_active |
| `inventory_stock` | tenant_id, branch_id, ingredient_id, qty_milli, updated_at |
| `inventory_movements` | id, tenant_id, branch_id, ingredient_id, kind (`COMPRA`,`VENTA`,`REVERSA_VENTA`,`MERMA`,`AJUSTE_CONTEO`,`PRODUCCION_ENTRA`,`PRODUCCION_SALE`,`INICIAL`), qty_milli (con signo), balance_after_milli, unit_cost, ref_type, ref_id, reverses_id, notes, created_by, created_at (inmutable) |
| `recipes` / `recipe_lines` | como hoy (variante o preparación, versión, estado, rendimiento, waste_bp) |
| `purchases` / `purchase_lines` | proveedor, factura, total, pagado de caja, expires_on |
| `cook_batches` | crudo, cocido, cantidades, rendimiento real vs. esperado, costo (inmutable) |
| `production_batches` | preparación producida y sus insumos |
| `stock_counts` / `stock_count_lines` | motivo (`RUTINA`/`CONTINGENCIA`/`APERTURA`), sistema vs. contado |
| `inventory_failures` | como hoy (el inventario nunca impide vender) |

### 4.6 Gastos, nómina, auditoría, QR
| Tabla | Columnas clave |
|---|---|
| `expense_categories` / `expenses` | como hoy (voided_*) |
| `employees` / `payroll_payments` / `employee_advance_movements` | como hoy (único: un pago por empleado y día) |
| `audit_events` | id, tenant_id, actor_id, actor_role, on_behalf_of?, action (`PRECIO_CAMBIADO`, `ROL_CAMBIADO`, `PAGO_ANULADO`, `DESCUADRE_APROBADO`, `SOPORTE_ENTRO`…), entity, entity_id, before, after, reason, at (inmutable) |
| `client_errors` | errores del navegador, con tope por usuario |
| `qr_tokens` / `customer_order_requests` / `qr_rate` | como hoy (si entra) |

---

## 5. Interfaz más amigable

### 5.1 Principios
- **Objetivos táctiles de 48-56 px**, acción principal **abajo** (zona del pulgar) y nada importante en las esquinas de arriba.
- **Un número grande, una acción grande**: cada pantalla responde una pregunta ("¿qué mesa?", "¿cuánto paga?").
- Estados **siempre con icono + texto + color**, nunca solo color.
- Errores en español sencillo, diciendo **qué pasó y qué hacer**: "La caja está cerrada. Pídele a la cajera que la abra." en vez de "P0001".
- **Estados vacíos útiles**: "Aún no hay insumos. Empieza por los 20 más usados → [Agregar insumo]".
- Modo claro y oscuro; preferencia por usuario y valor por defecto por restaurante.
- Accesibilidad: contraste AA, foco visible, navegación por teclado en caja y admin, `aria-live` para "pedido enviado" y comandas nuevas, respeto de `prefers-reduced-motion`, textos escalables hasta 200 %.

### 5.2 Mesero (celular, una mano, de pie)

```
┌──────────────────────────────┐        ┌──────────────────────────────┐
│ Salón ▾        ● Todo enviado│        │ ← Mesa 7          $ 46.000   │
│ [Todas][Mías][Pidió cuenta]  │        │ 🔍 Buscar "perr", "coca"...   │
│                              │        │ [Frecuentes][Perros][Hambur…]│
│ ┌────┐┌────┐┌────┐┌────┐     │        │ ┌──────────┐┌──────────┐     │
│ │ 1  ││ 2  ││ 3  ││ 4  │     │        │ │PERRO     ││PERRO     │     │
│ │libre││🟠12m││libre││💬  │     │        │ │SENCILLO  ││ESPECIAL  │     │
│ └────┘└────┘└────┘└────┘     │        │ │ $8.000 ②││ $12.000  │     │
│ ┌────┐┌────┐┌────┐┌────┐     │        │ └──────────┘└──────────┘     │
│ │ 5  ││6+7 ││ 8  ││ 9  │     │        │   (toque = +1 · mantener =   │
│ │🍽 ✓││🟠Ana││libre││libre│     │        │    adicionales y nota)       │
│ └────┘└────┘└────┘└────┘     │        │                              │
│                              │        │ ┌──────────────────────────┐ │
│ 🍽 2 platos listos para llevar│        │ │ Enviar a cocina · 4 ítems│ │
│ [ + Para llevar ]  [ Cola ]  │        │ └──────────────────────────┘ │
└──────────────────────────────┘        └──────────────────────────────┘
        Mesas (inicio)                          Armar pedido
```
- **Frecuentes primero**: los 8-12 productos más vendidos de la semana como primera pestaña. La mayoría de pedidos se arma sin buscar.
- **Búsqueda tolerante** (sin tildes, prefijos, "hamb esp"), sobre la carta en memoria, instantánea y sin red.
- **Un toque = +1** y el contador aparece en la tarjeta; deslizar a la izquierda en el resumen = −1. **Mantener presionado** (o el botón "+ adic.") abre la hoja de adicionales con los del grupo como chips grandes y una nota rápida ("sin cebolla", "bien asado" como sugerencias).
- **Resumen fijo abajo** con total y botón grande; al enviar, vibración corta y toast "Enviado a cocina ✓". Si no hay red: "Guardado en el teléfono · se enviará solo" en ámbar.
- **Indicador de envío permanente** arriba: `● Todo enviado` (verde) · `⟳ 2 enviando` (ámbar) · `! 1 con error` (rojo, toque = ver y reintentar).
- Tarjeta de mesa: número enorme, minutos desde que se abrió, mesero, icono "pidió cuenta" y "platos listos".
- Repetir la última ronda ("otra igual") en el detalle del pedido.

### 5.3 Caja (PC con teclado)

```
┌───────────────────────────────────────────────────────────────────────────┐
│ Caja · Turno #18 abierto 4:02 p. m.   [F2 Buscar] [F3 Gasto] [F8 Cocina]   │
├───────────────────────────┬───────────────────────────────────────────────┤
│ POR COBRAR (6)            │  Mesa 6+7 · Ana · #231              $ 86.000  │
│ ▸ Mesa 6+7   $86.000 💬   │  2× PERRO ESPECIAL ......... $24.000          │
│   Mesa 2     $34.000      │  1× HAMBURGUESA DOBLE ...... $22.000          │
│   Llevar José $18.000     │  ...                                          │
│   Domicilio 3 $41.000 🛵  │  ───────────────────────────────────────────  │
│                           │  Medio:  [1 Efectivo] [2 Nequi] [3 Datáfono]  │
│                           │  Recibido: [ 100.000 ]  [Exacto][50k][100k]   │
│                           │  Cambio:   $ 14.000                           │
│                           │  [Dividir ▾]  [Descuento]  [Propina ☐]        │
│                           │  ┌─────────────────────────────────────────┐  │
│                           │  │        COBRAR $86.000  (Enter)          │  │
│                           │  └─────────────────────────────────────────┘  │
└───────────────────────────┴───────────────────────────────────────────────┘
```
- **Atajos**: `F2` buscar pedido o mesa, `↑/↓` moverse en la lista, `1-9` medio de pago, `E` exacto, `Enter` cobrar, `F3` gasto, `F4` entrada o salida, `F8` abrir cocina, `Esc` cancelar. La ayuda aparece con `?`.
- **Dividir**: "partes iguales (2-10)" o "por productos" (marcar líneas); muestra lo que falta y propone la siguiente cuota.
- **Cierre a ciegas guiado** (asistente de 4 pasos con barra de progreso):
  1. **Antes de contar**: pedidos sin cobrar (bloquea, con enlace a cada uno) y comandas sin "Salió" (avisa).
  2. **Electrónico**: Nequi, Daviplata y datáfono con cantidad y total, cada uno con "✓ coincide con mi extracto" o "✗ no coincide" + nota.
  3. **Efectivo**: conteo **por billete y moneda** (100.000 × ▢, 50.000 × ▢ … 50 × ▢) con suma automática. Nunca muestra el esperado.
  4. **Resultado**: "Cuadra ✓", "Diferencia pequeña, queda registrada" o "Requiere aprobación de un administrador" (sin cifras para el cajero) → imprimir Z.
- La autorización del admin abre un diálogo en la misma pantalla ("Autoriza: anular pago de $34.000 · Mesa 2") con usuario y clave o PIN.

### 5.4 Cocina (monitor o TV, a distancia)

```
┌───────────────────────────────────────────────────────────────────────────┐
│ COCINA · Plancha ▾        14 en cola    🔔 ON    ● En vivo    4:37 p. m.  │
├──────────────────┬──────────────────┬──────────────────┬──────────────────┤
│ MESA 6 + 7    #231│ LLEVAR · JOSÉ #232│ MESA 2      #233 │ DOMICILIO   #234 │
│ Ana      ⏱ 16 min│ Carlos    ⏱ 9 min │ Ana      ⏱ 3 min │ Caja    ⏱ 1 min │
│ ███ ROJO ███████ │ ███ NARANJA █████ │ (normal)         │ (normal)  NUEVA  │
│ 2 PERRO ESPECIAL │ 1 SALCHIPAPA      │ 3 PICADAS        │ 2 HAMBURGUESA    │
│   + queso        │   MIXTA           │   CON TODO       │   DOBLE          │
│ 1 HAMB. DOBLE    │ ⚠ CAMBIO: se anuló│                  │   sin cebolla    │
│   sin cebolla    │   1 gaseosa  [Visto]                 │                  │
└──────────────────┴──────────────────┴──────────────────┴──────────────────┘
```
- **Alto contraste** fijo (fondo casi negro, texto blanco, tamaño mínimo 28 px a densidad media). Tema propio derivado de la paleta pero con contraste garantizado (≥ 7:1).
- Franja de color + **minutos grandes** + texto ("ATRASADA"); parpadeo suave solo al llegar una comanda nueva (respeta movimiento reducido).
- Cantidad grande a la izquierda, adicionales y notas en una línea aparte en color de acento. Cambios posteriores con banda de aviso y botón "Visto".
- Botón "🔔 Toca para activar el sonido" grande la primera vez; indicador "● En vivo / ⚠ Reconectando".
- Abrir en segundo monitor desde caja: igual que hoy (ventana independiente + Window Management API si hay permiso), o un **dispositivo vinculado** con código para la TV o la tablet.

### 5.5 Administrador

```
┌───────────────────────────────────────────────────────────────────────────┐
│ Resumen · Hoy ▾ (jueves 27 nov)                                [Modo ☾]    │
│ ⚠ 3 agotados · 2 bajo mínimo · 1 descuadre por aprobar · 4 sin receta  ›  │
├──────────────┬──────────────┬──────────────┬──────────────┬───────────────┤
│ Ventas       │ Pedidos      │ Ticket prom. │ Gastos       │ Resultado     │
│ $ 2.840.000  │ 118          │ $ 24.068     │ $ 410.000    │ $ 1.120.000   │
│ ▲ 12 % vs jue│              │              │              │               │
├──────────────┴──────────────┴──────────────┴──────────────┴───────────────┤
│ Ventas por hora ▁▂▃▅▇█▆▃▂   ·  Top 5 productos  ·  Medios de pago        │
└───────────────────────────────────────────────────────────────────────────┘
```
- **Barra de alertas** arriba con lo que exige acción, cada una con su enlace.
- Formularios con validación en vivo y mensajes por campo ("El precio debe ser mayor que $0"), confirmación explícita en lo irreversible ("Anular gasto: escribe el motivo") y "¿Guardar cambios?" al salir sin guardar.
- Tablas con búsqueda, filtros y exportar CSV; en el celular se ven como tarjetas.
- **Asistente de primer uso** (salón → estaciones → medios de pago → carta → insumos y recetas de los 20 más vendidos → usuarios).

### 5.6 Paleta de colores ajustable (Administración → Apariencia)

**Tokens** (lo único que usan los componentes): `primary`, `secondary`, `accent`, `background`, `surface`, `text`, `success`, `warning`, `danger`. De cada uno se derivan `-hover`, `-soft` (fondos suaves), `-contrast` (texto encima) y la escala `50…950`, más tokens de **estado** con significado fijo:

| Token de estado | Se usa en | Regla |
|---|---|---|
| `--status-sent` | "Todo enviado", pagado, cuadra | derivado de `success` |
| `--status-pending` | "Enviando", atrasada, aviso | derivado de `warning` |
| `--status-error` | "Con error", stock negativo, dinero negativo, muy atrasada | derivado de `danger` |

**Cómo funciona**
- Se guarda por restaurante en `tenant_themes` (claro y oscuro). Se aplica con **CSS custom properties** en `:root` (`data-theme="light|dark"`). Tailwind 4 lee los tokens con `@theme`, así `bg-primary` y `text-danger` existen y **no hay colores fijos** (regla de lint que rechaza `bg-red-600`, `#hex` y `rgb()` en plantillas y estilos de componentes).
- **Temas predefinidos**: "Índigo" (por defecto), "Brasa" (naranja/rojo), "Bosque", "Océano", "Grafito" y "Alto contraste".
- **Generar desde un color base**: se elige un color y se crea la escala en **OKLCH** (tonos parejos a la vista), y también la variante oscura.
- **Vista previa en vivo** con una maqueta real (tarjeta de mesa, botón enviar, indicador de envío, comanda de cocina, fila de stock negativo) en claro y oscuro, antes de guardar.
- **Aviso de contraste** WCAG AA: texto normal ≥ 4,5:1, texto grande y elementos de interfaz ≥ 3:1. Muestra la pareja que falla ("El texto sobre Primario tiene 2,8:1") y ofrece **"Corregir automáticamente"** (ajusta la luminosidad lo mínimo necesario).
- **Los colores de estado siguen claros con cualquier paleta**: si el admin escoge un `success` parecido a `danger` (distancia de color pequeña) o con poco contraste, se avisa y se ajusta. Además, el estado nunca depende solo del color (icono + texto).
- **"Restaurar por defecto"** con confirmación.
- **Offline y sin parpadeo**: el tema llega en el arranque y se guarda en IndexedDB y en una copia mínima en `localStorage`, que un script en `index.html` aplica **antes** de que cargue Angular.
- La cocina usa su variante de alto contraste derivada del primario (no se puede poner por debajo de 7:1).
- Cambiar el tema queda en la auditoría y llega en vivo a las pantallas abiertas por WebSocket.

---

## 6. Plan por fases

Cada fase termina **usable y probada por ti**, con pruebas automáticas en verde y el README actualizado. No se pasa a la siguiente sin tu aprobación. Cambios de orden respecto a la idea inicial:
- La **cola de envío offline** entra en la Fase 3 (es el camino de envío del pedido; agregarla después obligaría a rehacerlo). La Fase 7 completa el resto del offline.
- **Domicilios** va con caja (Fase 4) y **QR** al final (Fase 8), como aprobaste.
- La Fase 1 se dividió: la **base de temas** queda en la Fase 1 y el **editor de Apariencia** pasa a la Fase 2, junto con carta y salón.
- El **simulador del día** crece en cada fase desde la 3.

### Fase 0 · Entorno, base local y semillas ✅ aprobada
**Entregado**
- Proyectos revisados: Angular 22.3 y Nest 12.6 sobre Node 26. En Nest, Jest → **Vitest** (con `unplugin-swc`); `strict` explícito y `noUncheckedIndexedAccess` en los dos; scripts de `npm`; README y `AGENTS.md` al día.
- `pos-api/.env` (ignorado por git) y `.env.example` sin claves.
- Nest `core`: configuración validada con zod, logs JSON con `redact`, `X-Request-Id`, filtro de errores en español (`{ code, message, details?, requestId }`, también para los errores de Postgres), `inTenant()` con RLS y un reintento ante conflictos, **dinero** (pesos enteros, puntos básicos, redondeo único, impoconsumo incluido, partes iguales exactas), **fechas** (día de negocio en Bogotá con Temporal), ids uuid v7, `GET /health` y `GET /ready`.
- **Chequeo del rol al arrancar**: la API se niega a iniciar si `DATABASE_URL` usa un rol superusuario, con `BYPASSRLS` o dueño de las tablas.
- Migraciones Drizzle (esquema `pos`): plataforma (restaurantes, sedes, usuarios, membresías, configuración) + catálogo (estaciones, carta, adicionales, salón, medios de pago), con FKs compuestas `(id, tenant_id)`. Migración escrita a mano: **RLS en las 15 tablas**, funciones de contexto, `pos_app` sin `DELETE` ni `TRUNCATE`, ayudante `pos_meta.apply_tenant_rls()` para las tablas futuras.
- Herramientas: `db:reset` / `db:migrate` / `db:seed` / `db:fresh`, que solo corren contra `pos_dev` o `pos_test` locales.
- Importador `carta:importar` (porte del script de Python, mismas coordenadas fijas): Excel → `carta.json` versionado. **Comparado dato por dato con la carta del sistema actual: idéntico** (150 variantes con su precio y orden, 33 adicionales).
- Semilla DEMO: 11 categorías, 143 productos, 150 variantes, 33 adicionales (no se ofrecen en bebidas ni jugos), 12 mesas en 2 zonas, 3 estaciones con el reparto supuesto, 5 medios de pago y 5 usuarios (`super`, `admin`, `cajero`, `mesero`, `cocina`) con la clave guardada con scrypt.
- Angular: Tailwind 4 con **solo tokens semánticos** (la paleta de Tailwind está apagada), tokens claro y oscuro (contraste AA verificado en todos los pares), `lint:colors` con sus pruebas, proxy `/api` → API, ruta diferida con la página **Estado del sistema** (aplicación · API · base de datos, con icono + texto + color y ayuda cuando algo falla).
- `npm run check` en los dos proyectos.

**Pruebas automáticas (en verde)**: API 60 (38 unitarias + 22 de integración contra `pos_test`); web 5 de componentes + 3 del lint de colores. Entre ellas: rol de conexión (incluida la prueba que falla con un rol que salta RLS), RLS en toda tabla, aislamiento real entre dos restaurantes (leer, crear, cambiar), "nada se borra", semilla e importador, dinero con propiedades aleatorias, fechas en Bogotá y formato de errores. Además se comprobó que, con el rol dueño, las pruebas de rol y RLS fallan (9 en rojo).

**Cómo lo pruebas**: ver los comandos en el mensaje de entrega de la Fase 0 (y en los README).
**Terminado cuando**: la base se reinicia y siembra con un comando en menos de 30 s (toma ~3,5 s); pasan las pruebas de `money`, del importador, del rol y de RLS; la página de estado muestra todo en verde.

### Fase 1 · Login, roles, restaurantes, usuarios, layout y base de temas ✅ aprobada
**Resultado**: API 138 pruebas y web 54 + 8 de scripts, en verde (bundle inicial 89,8 kB comprimido); recorrido real en Chrome con los 5 usuarios del DEMO 18/18; Lighthouse en el login: accesibilidad 100 y buenas prácticas 100; los 6 temas cumplen AA en claro y oscuro. Las pruebas encontraron y se corrigieron: ids duplicados en los campos (la etiqueta no enfocaba el campo), el botón "Guardar" que nunca se deshabilitaba, y el tema que volvía a Índigo al recargar sin sesión.

**Entrega**
- Login con usuario y clave (`@nestjs/authentication`), refresh rotatorio, logout, cambio de clave obligatorio en el primer ingreso, límite de intentos.
- Guards (JWT, contexto del restaurante, roles, solo lectura), `token_version`, RLS con el contexto de cada petición; OpenAPI (`@nestjs/swagger`) y helmet.
- Super admin: crear restaurante y su admin, activar o desactivar, modo soporte (60 min, solo lectura, auditado).
- Admin: crear y editar usuarios de su restaurante (cajero, mesero, cocina), desactivar y cambiar rol.
- Layout por rol (celular para mesero, escritorio para caja y admin), redirección según el rol, páginas de "sin permiso" y "restaurante desactivado".
- **Base de temas**: tokens completos, modo claro y oscuro (preferencia por usuario y valor por defecto del restaurante), **temas predefinidos**, paleta del restaurante guardada en la base y aplicada con CSS custom properties, **caché sin parpadeo** (aplicada antes de que cargue Angular, también sin red) y lint de colores fijos en el `check`.
- Kit `ui/` inicial: botón, campo, diálogo, hoja, toast, estado vacío e insignia.

**Cómo lo pruebas**: entra con cada usuario de prueba y verifica que cada uno llega a su pantalla; desactiva el restaurante DEMO como super y confirma que el admin queda fuera al instante; cambia entre los temas predefinidos y entre claro y oscuro; recarga sin red y el tema se mantiene sin parpadeo.
**Terminado cuando**: pasan las pruebas de **aislamiento** (el admin del restaurante B no ve ni toca nada del A, en **todos** los endpoints, con una prueba automática que recorre el OpenAPI), de roles, de login (usuario inexistente y clave mala responden igual) y de modo soporte (todo lo que no es `GET` se rechaza); los presets cumplen contraste AA; Lighthouse a11y ≥ 95 en el login.

### Demo visual · Carta pública del restaurante (prioridad, 2026-11-28)
Pedida para mostrarle al jefe antes de seguir con la Fase 2. Solo la parte que ve el cliente: no cambia las pantallas del mesero, la caja ni el administrador. La única excepción es la foto opcional por producto en Administración → Carta.
- `projects/carta-qr` (base visual de la Fase 8): portada con logo e identidad, categorías, productos con foto grande, precio y descripción, detalle con variantes y adicionales, y un carrito local. **No envía pedidos**: el botón final dice "Pronto podrás pedir desde tu mesa".
- Endpoint público de **solo lectura** de la carta, identificado por un código del restaurante, sin costos ni datos internos.
- Diseño con la skill `frontend-design`: un preset comercial nuevo con tokens y contraste AA, responsivo (celular, tablet y escritorio), ≤ 80 KB de JS inicial, e imágenes optimizadas con carga diferida.
- Plan de diseño **aprobado** (2026-11-28): preset "Ají" (rojo ají, mostaza, coral y blanco salsa; AA verificado), Bricolage Grotesque como única familia, la etiqueta del precio como elemento protagonista, carta en cuadrícula y carrito lateral en escritorio. Carta en el puerto 4201 (`/c/demo`), 17 descripciones de ejemplo solo en la semilla del DEMO, preset propio de la carta y `sharp` para las fotos.
- Bloques:
  1. **API de la carta pública** ✅ (commit `pos-api` 0a3d185): `GET /api/public/carta/:codigo`, `tenants.public_code`, `pos.public_tenant_by_code()`, `tenant_themes.carta_preset`, y la semilla con el código `demo` y las descripciones.
  2. **Fotos** ✅ (commits `pos-api` 442c3b4 y `pos-web` 7c1dfd1): subir y quitar la foto en Administración → Carta (solo el administrador; JPG/PNG/WebP de hasta 5 MB validados por su contenido, WebP en dos tamaños sin metadatos), `GET /api/public/fotos/...` y `npm run fotos:importar` (logo, portada y fotos por nombre).
  3. **`projects/carta-qr`** ✅ (commit `pos-web`): segunda app de Angular sin router, sin HttpClient y sin formularios (≈ 51 KB de JS inicial comprimido). Portada con foto (la de portada o la de un plato con descripción) y logo provisional con iniciales, categorías (tira fija en el teléfono, columna en escritorio), cuadrícula con respaldo de color e ícono por categoría, detalle en `<dialog>` (hoja abajo en el teléfono, panel centrado en escritorio) con tamaños, adicionales obligatorios y opcionales, y pedido guardado en el teléfono (`localStorage`, se recalcula con la carta vigente). Tema "Ají" en `src/shared/theme/carta-presets.ts` + `projects/carta-qr/src/tokens.css` (una prueba verifica que coincidan y que cumplan AA), mayúscula inicial que respeta siglas y marcas, y un solo momento animado (la etiqueta del precio salta al pedido; nada con "reducir movimiento").
     - Ajustes tras ver la referencia (2026-11-29): rojo más naranja (`#cc3a1e`), botones en píldora, detalle con la foto a todo el ancho y botón de cerrar flotante, adicionales como lista con "+ $" a la derecha y una etiqueta "Opcional / Elige 1", cantidad con − y + junto al botón "Agregar $total". Se mantiene la etiqueta mostaza del precio (identidad propia, no copia de la referencia).
     - Fotos: las 10 de `marca/fotos/` vienen con su nombre de Pexels, así que `npm run fotos:importar` no asoció ninguna en `pos_dev` (hay que renombrarlas por producto).
  4. **Pulido y entrega** ✅ (commit `pos-web`): revisión en Chrome (390, 768 y 1440 px; claro y oscuro) con fotos de prueba en `pos_test`, axe en el navegador real sin violaciones (contraste incluido) en la carta, el detalle y el pedido; "reducir movimiento" verificado; `content-visibility` en las categorías (143 platos); Lighthouse en celular con el build de producción: rendimiento 98, accesibilidad 100, buenas prácticas 100, SEO 100 con `robots.txt`. Pruebas: web 88 + carta 27 + scripts 9. README con la carta y los comandos `start:carta` y `start:carta:red`.
     - Pendiente para producción (Fase 8): servir con compresión (la API tampoco comprime la carta, ~42 KB) y precargar la foto de portada.
  5. **Rediseño "Carta clara"** ✅ (commit `pos-web`, 2026-11-29): el jefe no aprobó el estilo "Ají" y entregó un diseño aprobado, implementado igual en `projects/carta-qr` (sin cambios en la API ni en las pantallas del personal).
     - Celular: encabezado con logo y buscador, plato destacado ("El favorito de la casa"), chips, cuadrícula de 2 columnas con "+", barra flotante "Ver pedido". Detalle con foto de 260 px, adicionales y **nota para la cocina**. "Tu pedido" con miniaturas y **"Mostrar al mesero"** (letra grande). Tableta: el pedido baja debajo de la carta. Escritorio (≥ 1200 px): banda destacada y tres columnas.
     - Plus Jakarta Sans; tokens en `src/shared/theme/carta-presets.ts`: **4 fondos × 4 colores**, las 16 combinaciones con AA verificado por prueba. Vista previa por dirección: `/c/demo?fondo=oscura&color=verde`.
     - Única desviación del diseño: el contorno de las casillas usa el texto secundario (el borde de controles #E2DAD5 da 1,38:1 y una casilla necesita 3:1). Chips y buscador sí llevan #E2DAD5.
     - Corregido de paso: los enlaces a las categorías (`#cat-…`) salían de la carta por el `<base href="/">`; ahora llevan la ruta.
     - El editor de Apariencia de la carta quedó como pendiente aquí y se construyó en el bloque 6.
  6. **Editor de apariencia de la carta, destacados y dinamismo** ✅ (aprobado 2026-11-29; el resto de la Fase 2 sigue en pausa).
     - API (`pos-api` 349050e): `tenant_themes.carta_fondo` y `carta_color` (id o `#rrggbb`, AA validado; se quita `aji` y el DEMO queda en clara + tomate), `GET/PUT /api/theme/carta`, `products.featured_rank` (1-5) y `PUT /api/menu/featured`, todo auditado; la carta pública trae `theme` y `featured`, con `Cache-Control: public, no-cache` + ETag. Migración aplicada a `pos_dev`.
     - Administración (`pos-web` 280dbf0): Apariencia con pestañas «Personal» (sin cambios) y «Carta del cliente» (fondo, color o color propio con «Corregir automáticamente» y su versión oscura, vista previa en vivo, «Restaurar por defecto», «Ver la carta»); Carta con «Destacar en la carta» (hasta 5) y el panel para ordenarlos.
     - Carta pública (`pos-web` 9931207): apariencia desde la API sin destello (script de `index.html` + caché en el teléfono), `?fondo=&color=` solo en desarrollo, carrusel accesible de destacados del mismo tamaño, esqueleto (CLS 0), aparición al desplazarse, hover y toque. ~54 KB de JS; Lighthouse celular 95 / 100 / 100 / 100.
     - Sin destello desde la segunda visita de cada teléfono; en la primera, el teléfono aún no conoce la apariencia y el fondo cambia una vez cuando llega la carta (el esqueleto lo disimula).

### Fase 2 · Carta, salón y editor de Apariencia ✅ hecha (2026-12-01)
> **Estado 2026-12-01:** bloques 3 y plano hechos. El color propio se guarda en `tenant_themes.tokens.customColor` (sin migración) y `PUT /api/theme` avisa «ajustes» por tiempo real: las pantallas abiertas recargan el tema solas. La web genera principal y acento en OKLCH (mismo tono, solo cambia la luz) y los corrige hasta 4,5:1 sobre fondo y tarjetas, con su texto en blanco o casi negro. Plano: `PUT /api/floor/layout` con posiciones en % (0–100); el admin arrastra o usa flechas; el mesero puede ver sus mesas «como en el salón». Pendiente menor: la vista previa con comanda y stock negativo (llegan con F5).
> **Rediseño con la paleta de la marca (2026-12-01, pedido del usuario):** reemplaza el negro con dorado como defecto. Tema «Continental» claro con fondos arena (ni blanco ni negro), azul para las acciones, menta/naranja/lavanda/amarillo/rojo en detalles (cifras del resumen, mesas ocupadas, para llevar, franja de 6 colores arriba) y modo oscuro violeta profundo. El negro con dorado queda como tema «Noche». Carta: nuevo fondo «Arena» con color «Coral» por defecto. Migración `paleta_nueva`: pasa al nuevo defecto solo a quien seguía con el anterior. Los tonos claros de tomate, naranja y verde se oscurecieron un poco para cumplir AA sobre Arena.
> **Versión en negros (2026-12-01, pedido del usuario):** el defecto pasa a Continental **oscuro** (negros #121116/#1c1b22 con naranja #ff8a00 para las acciones y los demás colores en detalles); el claro queda con arena y naranja tostado. Carta: nuevo fondo «Carbón» + «Naranja» por defecto. Migración `paleta_negros`. Falta ver la imagen de referencia de Figma que mandó el usuario (el enlace no abre desde la nube) para ajustar el estilo.
> **Estilo de la referencia (2026-12-01):** con la imagen que mandó el usuario (app de comida oscura): fondo negro ciruela #1d1724, tarjetas #29222f más redondeadas y con sombra, rojo coral #ff5f57 como color principal (texto oscuro encima para cumplir AA), botones en píldora, campos con borde que se pinta al enfocar, títulos en dos tonos y un brillo suave arriba. Carta: Carbón + Coral. Migración `estilo_coral`.
> **Deshecho el mismo día:** el usuario pidió volver a la apariencia anterior (negros con naranja). Migración `carta_naranja` devuelve el defecto de la carta a Carbón + Naranja.
**Por bloques** (un commit por bloque, con `check` en verde en los dos proyectos):
1. **Carta** ✅ (commit): categorías, productos, variantes, agotado, adicionales, estaciones de cocina, auditoría de precios.
2. **Salón y mesero** ✅ (commit): zonas y mesas, medios de pago con comisión, `GET /bootstrap/mesero` y las pantallas del mesero (mesas y carta). Pendiente dentro de la fase: el plano opcional con arrastrar y soltar (lo dejo para el final del bloque 3 si lo quieres; las mesas ya tienen `pos_x/pos_y`).
3. **Apariencia** ✅: el editor de temas con color propio y el plano arrastrable.

**Entrega**
- Admin: categorías (estación, orden), productos, variantes y precios, agotado, adicionales (grupos mín./máx.), zonas y mesas (y plano opcional con arrastrar y soltar), estaciones de cocina y medios de pago con comisión.
- Auditoría de cambios de precio.
- `GET /bootstrap/mesero` (carta + mesas + configuración + tema, con `ETag` y `menu_version`).
- Mesero: pantalla de mesas (solo lectura todavía), carta con búsqueda y "frecuentes".
- **Administración → Apariencia**: generador de tonos desde un color base (OKLCH), vista previa en vivo (claro y oscuro, con piezas reales: mesa, botón enviar, indicador de envío, comanda, stock negativo), aviso de contraste WCAG AA con **corrección automática**, colores de estado que siguen siendo claros con cualquier paleta, **restaurar por defecto**, cambio en vivo en las pantallas abiertas.

**Cómo lo pruebas**: cambia el precio de un perro y mira que aparece en la auditoría y que el celular lo ve tras recargar; marca un producto agotado; crea una zona con 4 mesas; en Apariencia elige un color base, provoca un contraste insuficiente, corrígelo y restaura el tema por defecto.
**Terminado cuando**: la carta del celular abre en < 1 s con caché; las validaciones se muestran en español; las pruebas de carta pasan (no se borra nada, solo se desactiva); las pruebas del generador y del contraste pasan con paletas aleatorias (ningún par guardado queda por debajo de AA).

### Fase 3 · Pedidos del mesero, cocina en tiempo real y cola offline
> **Estado 2026-12-01:** hecha salvo la cola offline en IndexedDB (pasa a la Fase 7, con el arranque sin red). Tiempo real con **Server-Sent Events** (`GET /api/events`, avisos sin datos: «pedidos», «qr», «caja», «ajustes») en vez de WebSocket: solo hace falta servidor → pantallas, no necesita librería nueva y pasa por cualquier proxy; con varias instancias se cambia el `Subject` por LISTEN/NOTIFY. Colores de espera desde Administración → Ajustes (`kdsDelayedMin`/`kdsLateMin`, por defecto 8 y 15 min); anulados visibles tachados `kdsRecallMin` minutos con aviso y «Visto»; aviso de cambio de mesa; letra grande para TV; mover o unir mesas (`POST /orders/:id/tables`) y pasar a otro mesero (`POST /orders/:id/waiter`). Pendiente: simulador v1.
**Entrega**
- Crear pedido (mesa, llevar), agregar, notas, adicionales; **precios solo del servidor**; **idempotencia**; "caja cerrada → no hay pedidos" (con un turno de prueba abierto por semilla hasta la Fase 4).
- Ocupación derivada de mesas; pedir la cuenta; mover de mesa, unir mesas o pedidos, reasignar mesero; anular plato o pedido con motivo.
- Comandas por estación; **WebSocket** con salas y `rev`; pantalla de cocina (colores por espera, sonido, densidad, segundo monitor, cambios con "Visto", corrección de reloj); "Salió" (caja, admin o la mesera dueña; el cocinero solo si está activado); cola "qué llevar" del mesero.
- **Cola de envío en IndexedDB** con clave fija, reintentos con espera creciente, dependencia "agregar → crear", Web Locks e indicador de envío.
- Punto de enganche para inventario (`LineasEnviadas`), vacío hasta la Fase 5.
- Simulador v1: N pedidos de mesa y para llevar, cocina y "Salió".

**Cómo lo pruebas**: en el celular (o con la vista móvil del navegador) toma un pedido y verlo aparecer en la cocina en < 1 s; **apaga el WiFi**, toma 2 pedidos, enciéndelo y míralos llegar una sola vez; toca "Enviar" 5 veces rápido; mueve la mesa 3 a la 8 y mira que la comanda cambia de rótulo.
**Terminado cuando**: pasan las pruebas de **idempotencia concurrente** (50 envíos simultáneos con la misma clave = 1 pedido), de "el cliente no manda precios" (un precio en el cuerpo se ignora o rechaza), de una mesa con un solo pedido abierto bajo concurrencia, y de cocina sin precios; el simulador v1 termina con invariantes en cero.

### Fase 4 · Caja, cierre y domicilios
**Entrega**
- Abrir turno con base; cobrar parcial, mixto o dividido (partes iguales o por productos), propina voluntaria con confirmación, efectivo con cambio y billetes rápidos, comisión, referencia; descuento con tipo; factura externa; cambio de medio y anulación de pago (con autorización puntual del admin por **PIN de 4 a 6 dígitos** o su clave, con límite de intentos y bloqueo temporal; el admin define su PIN en su perfil).
- Gastos de caja y entradas o salidas; **asistente de cierre a ciegas** (4 pasos, conteo por denominación); tolerancias; aprobación por otro admin (o el único, con explicación y auditoría); turno cerrado que no se reabre.
- Informe X/Z y precuenta imprimibles (80 mm y "Guardar como PDF").
- Atajos de teclado de la caja.
- Domicilios: datos de entrega, valor del domicilio, autocompletar por teléfono, despachar (sale de cocina), entregado, tablero por domiciliario.
- Simulador v2: cobros, cierre y domicilios.

**Cómo lo pruebas**: abre caja con $100.000, cobra 5 pedidos con medios distintos, divide uno en 3, registra un gasto de $20.000, cierra contando $5.000 de menos y verifica que pide aprobación; aprueba como otro admin; imprime el Z.
**Terminado cuando**: pasan las pruebas de **dinero** (property-based: totales, impoconsumo, propina, partes iguales que suman exacto; efectivo esperado = base + efectivo − salidas + entradas), de **cobro doble simultáneo** (solo uno entra), de **cierre vs. pago concurrente**, de cierre a ciegas (ningún endpoint del cajero devuelve el esperado) y de anular lo pagado (prohibido); el simulador v2 da diferencia $0.

### Fase 5 · Inventario y recetas
> **Estado 2026-12-01:** hecho el núcleo. Insumos en g, ml o unidades; costo promedio ponderado en milésimas de peso; el stock es la suma del libro `inventory_moves` (inmutable, con prueba). Compras, merma, conteo con varianza (avisa «¿faltaron compras por registrar?» si venía en negativo), recetas por variante con costo y margen (lo quitado se marca, nada se borra), descuento al enviar a cocina o al pagar según Ajustes, reversa exacta si se anula antes de prepararse, alertas de mínimo y «vendidos sin receta». Pantalla Administración → Inventario. Pendiente: sub-recetas y precocidos, vencimientos con alerta, acciones de inventario de los adicionales, «bloquear si no hay», `inventory_failures` y el simulador v3.
**Entrega**
- Insumos (unidades, factor de compra, costo promedio, mínimo, porciones, precocido de…, bloquear si no hay); recetas con versiones, sub-recetas, ciclo y profundidad, merma por línea, copiar y costo por plato; acciones de inventario de los adicionales.
- Descuento al enviar a cocina (o al pagar, según configuración); reversa exacta si se anula antes de preparar; merma si se anula después; avisos de stock (no bloquean, salvo "bloquear si no hay"); fallos aislados en `inventory_failures`.
- Compras (con vencimiento), merma, producir, **precocinar** con merma real y costo, conteo (rutina y apertura), **varianza** (con "faltaron compras por registrar" cuando venía en negativo), alertas de mínimo y vencimiento, "vendidos sin receta".
- Semilla de inventario de ejemplo (insumos, porciones, precocido de pollo y las recetas de ejemplo del sistema actual) y la acción de inventario de "Porción de pollo" que ya trae `carta.json`.
- Simulador v3: con recetas.

**Cómo lo pruebas**: crea la receta del perro especial, vende 10, anula 1 antes de preparar y 1 después, y mira el libro; precocina 2.000 g de pollo crudo → 1.800 g y revisa costo y merma; haz un conteo y lee la varianza.
**Terminado cuando**: pasan las pruebas de **inventario** (stock = suma del libro para todo insumo; reversa exacta; sub-recetas; adicional "sin X" nunca negativo; receta rota → el pedido se crea igual y queda un fallo registrado; concurrencia sobre el mismo insumo sin perder gramos) y el libro rechaza `UPDATE` y `DELETE`.

### Fase 6 · Gastos, nómina, reportes, auditoría y contingencia
> **Estado 2026-12-01:** hecho lo principal. Gastos por categoría (de la caja salen del turno; anular los devuelve), empleados con pago diario, bonos, adelantos y descuento de la deuda (libro inmutable), resumen del negocio por día o rango (ventas, medios, costo de insumos, gastos, nómina, comisiones, ganancia estimada, más vendidos, ventas por hora, anulaciones por persona y alertas) con CSV, y contingencia: formato impreso con la carta y carga de comandas de papel (`MANUAL`, hora de la hoja, sin cocina, con inventario, hoja única). Pendiente: corregir una hoja con motivo, informe de cocina (tiempos), salud del sistema y el simulador completo.
**Entrega**
- Gastos con categorías y anulación; empleados, pago diario, bonos, adelantos y préstamos con saldo.
- Resumen del negocio con alertas; informe de control; auditoría de anulaciones por persona y cambios de medio; informe de cocina (tiempos); exportar CSV.
> **Adelantado 2026-12-02 (pedido del usuario): Modo contingencia del administrador** (`/admin/contingencia`). Formatos en hoja carta para imprimir (pedidos, carta con precios, inventario, ingresos y egresos, cierre de caja) y «jornadas en papel»: borrador que se corrige, revisión que ensaya la carga sin guardar y carga en una transacción con la hora del papel (turno cerrado con conteo y diferencia, pedidos cobrados con inventario por receta, entradas, gastos, compras/mermas/conteos; todo marcado con `contingency_day_id`). Pendiente: cobro mixto por pedido, adiciones en los pedidos de papel, nómina desde la jornada y jornadas que pasen de un día al otro más allá de medianoche.
- **Contingencia**: imprimir el formato y la carta con precios; cargar comandas de papel (`MANUAL`, hora del papel, sin cocina, con inventario y pago en el turno); evitar duplicado de la misma hoja; corregir con motivo mientras el turno siga abierto; conteo rápido y varianza.
- Salud del sistema (estaciones, fallos de inventario).
- **Simulador completo** = paridad con `auditoria-dia.mjs` (las 83 comprobaciones).

**Cómo lo pruebas**: corre `npm run simular -- 100` y lee el reporte; carga 3 comandas de papel y verifica que el efectivo y el inventario cuadran; paga a un empleado con descuento de adelanto.
**Terminado cuando**: el simulador de 100 pedidos pasa sus comprobaciones con invariantes en cero, y los informes coinciden con un auditor que recalcula directo en SQL.

### Fase 7 · Offline completo, impresión y puesta a punto
> **Estado 2026-12-01:** hecho lo principal. Service worker de Angular (`ngsw-config.json`, solo en producción y nunca en la demo): la app abre sin red tras el primer uso y la carta y mesas del mesero (`/bootstrap/mesero`, `/settings`) salen de la caché si la red tarda más de 4 s; el tiempo real lleva `ngsw-bypass`. Cola de envíos en IndexedDB (o localStorage) con la **misma Idempotency-Key** en cada intento, reintentos 5 s/15 s/30 s/1 min y al volver la red; un rechazo de la API (409, 400…) no se reintenta y queda visible con «Descartar». Impresión desde el navegador (precuenta, X/Z) en 80 mm. `scripts/respaldo.sh` (cifrado opcional) y `scripts/probar-respaldo.sh` probados con restauración real. `/api/docs` apagado en producción, con prueba (`test/produccion.int-spec.ts`: sin Swagger, CSP, nosniff, CORS cerrado). Revisado: RLS por restaurante, límite de intentos de login y de PIN, idempotencia del dinero, cuerpo JSON ≤ 64 kB. Pendiente: Background Sync, chequeo nocturno de invariantes y prueba de carga.
**Entrega**
- ngsw afinado (precarga por rol, aviso de versión nueva), arranque 100 % sin red tras el primer uso, Background Sync donde exista, cola visible en "Pendientes" con reintentar o descartar.
- Impresión **desde el navegador** (80 mm y "Guardar como PDF"): precuenta, Z, formato de contingencia y comanda de cocina opcional. La impresión directa a una térmica (ESC/POS, cajón, corte) queda para cuando haya impresora.
- Respaldo local `pg_dump` cifrado y **prueba de restauración** automática; chequeo nocturno de invariantes.
- Prueba de carga (meta de §2.7) y auditoría de accesibilidad.
- Revisión de seguridad a fondo (la que dijiste que haríamos después). Incluye: **`/api/docs` y `/api/docs-json` apagados en producción** (o detrás de login de plataforma); hoy se publican en cualquier entorno.

**Cómo lo pruebas**: modo avión con la app abierta y también cerrada (abrir desde el icono), tomar pedidos, volver a la red; imprimir la precuenta y el Z desde el navegador (papel o PDF); restaurar el respaldo en una base vacía.
**Terminado cuando**: el escenario sin red no pierde ni duplica nada, el respaldo se restaura y cuadra, y se cumplen las metas de rendimiento.

### Fase 8 · Pedido por QR del cliente
> **Estado 2026-12-01:** cerrada. Ya estaban la carta pública, las solicitudes que valida el mesero, el vencimiento, el tope de pendientes del restaurante y el límite por IP. Se agregó: máximo 3 solicitudes esperando por mesa (`MESA_CON_PEDIDOS_PENDIENTES`), cambiar el código del QR de una mesa (`POST /api/floor/tables/:id/rotate-qr`, el viejo deja de servir) y pruebas de ataque (cuerpo > 64 kB, precios inventados, cantidades raras, códigos falsos, inyección en el número de mesa, ráfaga de envíos) y de aprobación simultánea (el pedido entra una sola vez).
Carta pública ligera (segunda app), solicitudes que valida la mesera, límites de uso, rotar o revocar el QR, imprimir los QR, todos los mensajes de error para el cliente. Pruebas de ataque (cuerpo enorme, tokens falsos, abuso) y de concurrencia de validación.

### Experimental · Domicilios por WhatsApp (2026-12-02, rama aparte)
> **Estado 2026-12-02:** hecho en una rama aparte para probar; si no gusta se descarta y `HU-IALuisMiguel` queda igual. El cliente abre el link de domicilios (`/c/<código>?domicilio`), arma su pedido, llena nombre, celular, dirección, barrio, indicaciones y forma de pago (con cuánto paga si es efectivo) y lo envía: queda «por confirmar» en Caja → Domicilios y se abre WhatsApp con el mensaje ya escrito al número del restaurante (enlace `wa.me`, sin la API de pago de WhatsApp Business). La caja lo confirma (pasa a cocina como pedido DOMICILIO) o lo rechaza. Sin QR de mesa ni link, la carta pregunta «¿Estás en el restaurante o quieres domicilio?»; el QR único impreso lleva `?modo=mesa`. Administración → Domicilios por WhatsApp: encender, número, costo general, pedido mínimo y barrios con su costo. Migración `domicilios_link`. Presupuesto de la carta subió de 260 a 270 kB.
> **Pendiente:** el número real de WhatsApp, el costo (fijo o por barrio) y el pedido mínimo los define el dueño; el cliente no ve en la carta si la caja ya confirmó su domicilio (lo sabe por WhatsApp); cobro en línea no incluido.

### Experimental · Reservas desde la carta (2026-12-02, misma rama)
> **Estado 2026-12-02:** la pantalla de inicio de la carta ofrece una tercera opción «Reservar una mesa» (también link `/c/<código>?reserva=1`). El cliente elige día, personas y hora (solo las horas con mesas libres), ve las mesas libres o deja «la que esté libre», y deja nombre, celular y nota. La reserva queda «por confirmar»; el personal la confirma, marca «llegó», cancela o marca «no vino» en la pantalla «Reservas» (mesero, caja, admin), y el salón muestra las mesas reservadas de hoy. Si el cliente no llega N minutos antes de la hora (15 por defecto), la reserva sale «Liberada» y la mesa vuelve a estar disponible. Administración → Ajustes de reservas: encender, días, primera y última hora, cada cuántos minutos hay una hora, llegar antes, duración, anticipación mínima, hasta cuántos días y máximo de personas. Tabla `reservations` con RLS (migración `reservas`), máximo 3 reservas vivas por celular.
> **Pendiente:** recordatorio por WhatsApp al cliente; juntar mesas para grupos grandes; bloquear la mesa en la toma de pedidos cuando la reserva está cerca (hoy solo se avisa).

### Experimental · Códigos de descuento y promociones (2026-12-03, misma rama)
> **Estado 2026-12-03:** Administración → Códigos de descuento (admin, o el super en modo soporte): código, porcentaje y cupos. El cliente lo escribe al pedir desde la carta (mesa o domicilio); cada pedido gasta un cupo (UPDATE con `used < max`, sin carreras), sin cupos queda «Agotado», y si el pedido se rechaza el cupo vuelve. Al aprobar, el descuento pasa a `orders.discount_cop` con el motivo «Código X (10 %)». Promociones por producto (Administración → Carta, en cada producto): 2x1 (la comanda dice «(2x1)», el precio es el de uno), descuento % (baja el precio en la carta, el mesero y el cobro; redondeado a la centena) y combo. Los códigos no aplican a productos en promoción ni a la categoría «Promociones». Migración `descuentos_promociones`. Carta: botón «Agregar» grande, carrito grande siempre visible que salta al agregar; presupuesto 270 → 285 kB.
> **Pendiente:** un código vencido por tiempo (hoy solo por cupos); el cupo de un pedido que se vence sin atender no vuelve solo; el mesero y la caja aún no pueden escribir un código (solo el cliente desde la carta).

### Después (fuera de este plan)
Despliegue en la nube, facturación electrónica DIAN y varias sedes con interfaz propia. No se migran datos de Supabase: se arranca limpio (decisión 8).

> **Despliegue (adelantado 2026-12-02, pedido del usuario; elegido Railway):** `Dockerfile` + `railway.json` en los dos repos. La web es Caddy (`continental-front/despliegue/Caddyfile`): sirve pos-web y la carta (`/c/*` → `carta.html`) en el mismo origen y pasa `/api` a la API (SSE sin búfer, compresión, caché larga solo para archivos con huella). La API arranca con `db/tools/produccion.ts`: crea `pos_owner`/`pos_app` con `ADMIN_DATABASE_URL`, migra, y si la base está vacía crea el restaurante real (carta del Excel, logo de la marca, salón de `MESAS_INICIALES`, usuarios «super» y «admin» con `ADMIN_CLAVE_INICIAL` y cambio de clave obligatorio). `TRUST_PROXY` nuevo para la IP real detrás de proxies. `despliegue/docker-compose.yml` sirve para un servidor propio o para probar en un PC. Probado aquí con Docker (base vacía → carta y login en navegador; reinicio sin cambios). Pendiente: fotos en un bucket (hoy volumen en `/data/media`), respaldo automático de la base en Railway, decidir si los domicilios entran.

---

> **Adelantado 2026-12-03 (pedido del dueño): permisos por persona.** En Administración → Usuarios el administrador enciende o apaga permisos a cada cajero, mesero o cocina; el super administrador, en Restaurantes → «Usuarios y permisos», también a los administradores. 13 permisos (mesas, reservas, cocina, caja, gastos, puntos, informes, carta, salón, inventario, nómina, contingencia, ajustes); cada rol trae los suyos y `memberships.permissions` guarda solo las excepciones. «Usuarios» queda siempre del administrador. Cambiar el rol devuelve los permisos a los del rol nuevo. Pendiente: que el menú de la persona se actualice solo al instante (hoy al renovar la sesión o recargar; la API ya aplica el cambio en la siguiente petición), y revisar pantallas de Administración que lean datos de otra zona cuando se le dan a alguien sin rol de administrador.

## 7. Pruebas automáticas

| Capa | Herramienta | Qué cubre |
|---|---|---|
| Reglas puras (Nest) | **Vitest** + **fast-check** | Totales, impoconsumo, propina, comisión, partes iguales, explosión de recetas, tolerancias de caja, varianza |
| Integración (Nest + Postgres) | Base `pos_test` (se reinicia al empezar; las pruebas se niegan a correr contra otra base) y **un restaurante nuevo por prueba**, conectándose como `pos_app` (con RLS) | Cada endpoint con su base real: permisos, reglas e invariantes |
| Concurrencia | Peticiones simultáneas reales (`Promise.all` sobre HTTP) | Misma clave × 50; dos cobros al mismo pedido; cierre mientras se cobra; dos meseras en la misma mesa; dos ventas del mismo insumo |
| **Aislamiento entre restaurantes** | Recorredor del OpenAPI | Con el token de B, cada ruta con ids de A → 404, y ninguna lista devuelve filas de A. Prueba de RLS: una consulta sin `app.tenant_id` devuelve 0 filas |
| Contrato | OpenAPI generado + tipos del front | El build de Angular falla si la API cambió sin actualizar el cliente |
| Angular | Pruebas de componentes (Vitest, por defecto en Angular 21) | Carrito, cola de envío (con IndexedDB falso), tema y contraste, asistente de cierre |
| E2E | **Playwright** (vista de celular y de escritorio) | Login por rol, pedido → cocina → salió → cobro → cierre; modo sin red; temas |
| **Simulador del día** | `scripts/simular-dia.ts` (API real + WebSocket, todos los roles) + **auditor independiente** en SQL | Apertura, servicio, adiciones, doble toque, mover y unir, anulaciones, cocina, domicilios, cobros (mixto, doble simultáneo, insuficiente, cortesía), contingencia, inventario, cierre con diferencia $0 e invariantes en cero |
| Invariantes | `check_invariants()` | Se corre al final de **cada** prueba de integración y del simulador |

Pruebas por fase (resumen): F0 dinero e importador · F1 aislamiento, roles y soporte · F2 carta · F3 idempotencia, precios del servidor, mesas y cocina · F4 dinero y caja concurrentes · F5 inventario y libro · F6 simulador completo · F7 offline, respaldo y carga · F8 ataques QR.

---

## 8. Tabla de paridad

| Función actual | Dónde queda (Nest · Angular) | Fase |
|---|---|---|
| Login por usuario sin correo | `auth` · `/login` | 1 |
| Cambio de clave | `auth` · perfil | 1 |
| Roles y guards (permisos en el servidor) | `core/auth` · guards | 1 |
| Multi-restaurante, FKs compuestas, RLS | `core/db` + migraciones | 0-1 |
| Crear restaurante y su admin | `platform` · `/super` | 1 |
| Restaurante desactivado | `TenantContextGuard` · pantalla "desactivado" | 1 |
| Modo soporte 60 min, solo lectura | `platform` + guard · banda "Soporte" | 1 |
| Usuarios del restaurante | `users` · admin/usuarios | 1 |
| Rol dispositivo de cocina | `users/kitchen-devices` · vincular | 3 |
| Configuración por restaurante | `tenants` · admin/configuración | 1-4 |
| **Paleta ajustable** (nuevo): tokens, presets, claro/oscuro, caché | `tenants/theme` · `core/theme` | 1 |
| **Editor de Apariencia** (nuevo): generador, vista previa, contraste, restaurar | `tenants/theme` · admin/apariencia | 2 |
| Carta: categorías, productos, variantes, agotado | `menu` · admin/carta | 2 |
| Adicionales (grupos, precios) | `menu` · admin/adicionales | 2 |
| Adicionales con gramaje | `inventory` · admin/adicionales | 5 |
| Zonas y mesas | `floor` · admin/salón | 2 |
| Estaciones de cocina | `kitchen` · admin/configuración | 2 |
| Medios de pago y comisiones | `cash` · admin/configuración | 2 |
| Auditoría de precios | `audit` | 2 |
| Crear pedido sin precios del cliente | `orders` · mesero/pedido | 3 |
| Idempotencia | `core/idempotency` | 3 |
| Cola offline + indicador | `offline/SyncService` · barra de estado | 3 |
| Sin caja abierta no hay pedidos | `orders` (regla) | 3-4 |
| Agregar con un toque, + adicionales | mesero/pedido | 3 |
| Mover mesa, unir mesas, unir pedidos, reasignar | `orders`/`floor` · detalle del pedido | 3 |
| Pedir cuenta, precuenta | `orders` · detalle | 3 (imprimir 4) |
| Anular plato o pedido con motivo | `orders` | 3 |
| Pedido vacío se anula solo | `orders` (regla) | 3 |
| Cocina en tiempo real por estación | `kitchen` + `realtime` · `/cocina` | 3 |
| Sonido, segundo monitor, densidad, colores | `/cocina` | 3 |
| "Salió" (caja, admin, mesera dueña) | `kitchen` · caja, cola, detalle | 3 |
| Cocinero puede marcar (opcional), deshacer, recuperar | `kitchen` · `/cocina` | 3 |
| Comanda modificada + "Visto" | `kitchen` | 3 |
| Cola "qué llevar" del mesero | `kitchen` · mesero/cola | 3 |
| Abrir turno con base | `cash` · caja | 4 |
| Cobro parcial, mixto, dividido, propina, cambio, billetes | `cash` · caja/cobrar | 4 |
| Descuento con tipo, cortesía | `orders`/`cash` | 4 |
| Factura externa (referencia) | `cash` | 4 |
| Cambio de medio y anular pago | `cash` · con autorización | 4 |
| Autorización del admin en la caja | `auth/grants` · diálogo | 4 |
| Gastos de caja, entradas y salidas | `cash`/`expenses` | 4 |
| Cierre a ciegas, tolerancias, aprobación | `cash` · asistente | 4 |
| Electrónico antes de contar | `cash` · paso 2 | 4 |
| Informe X/Z | `cash`/`reports` · imprimir | 4 |
| Domicilios | `delivery` · caja/domicilios | 4 |
| Insumos, porciones, precocido | `inventory` · admin/insumos | 5 |
| Recetas, versiones, sub-recetas, costo | `inventory` · admin/recetas | 5 |
| Descuento automático por receta | `inventory` (enganche desde `orders`) | 5 |
| Libro inmutable, stock = suma | migración + `inv_apply_movement` | 5 |
| Stock negativo con alerta / bloquear si no hay | `inventory` · alertas | 5 |
| Compras, vencimientos, merma, producir, precocinar | `inventory` · admin/inventario | 5 |
| Conteo y varianza | `inventory` · admin/inventario | 5 |
| Fallos de inventario aislados | `inventory` · salud del sistema | 5 |
| Gastos (admin) | `expenses` · admin/gastos | 6 |
| Empleados, nómina, adelantos y préstamos | `payroll` · admin/personal | 6 |
| Resumen del negocio | `reports` · admin/resumen | 6 |
| Informe de control | `reports` · admin/control | 6 |
| Auditoría de anulaciones y cambios | `audit`/`reports` · admin/auditoría | 6 |
| Contingencia (papel → `MANUAL`) | `contingency` · caja/contingencia | 6 |
| Errores del navegador | `audit/client-errors` | 6 |
| Exportar CSV | `reports` | 6 |
| Invariantes nocturnas | `check_invariants()` + script | 6-7 |
| PWA instalable | ngsw | 1 (básico) · 7 (completo) |
| Respaldo y prueba de restauración | scripts | 7 |
| Pedido por QR del cliente | `qr` · `projects/carta-qr` + bandeja | 8 |

---

## 9. Riesgos

| Riesgo | Impacto | Mitigación |
|---|---|---|
| Reescribir pierde reglas finas que la versión actual aprendió en 30 migraciones y una auditoría | Errores de dinero o inventario | La tabla de paridad + portar las comprobaciones de pgTAP y `auditoria-dia.mjs` como pruebas de aceptación de cada fase |
| La versión actual sigue en producción y crece mientras se hace la nueva | Dos sistemas | No se toca la actual; la nueva arranca limpia con la carta del Excel (decisión 8) |
| Offline + tokens que vencen durante un corte largo | Pedidos sin enviar | Refresh de 14 h; la cola espera y reintenta al volver la red; nunca descarta |
| Varias pestañas o equipos de la misma persona | Envíos dobles | Idempotencia en el servidor + Web Locks en el cliente |
| Audio y ventanas en el monitor de cocina (permisos del navegador) | Cocina sin sonido | Botón de activación visible + indicador; dispositivo vinculado como alternativa |
| Paleta mal elegida por el admin | Pantallas ilegibles | Contraste verificado al guardar, corrección automática, estados con icono + texto |
| Drizzle v1 está en RC (versión candidata) | Un cambio de API antes de la versión final | Versión fija en `package-lock.json`; el acceso a datos queda en repositorios por módulo, así un cambio toca pocos archivos |
| Alcance grande | Retraso | Fases pequeñas y usables; QR y DIAN fuera del núcleo |

## 10. Preguntas

Las 11 preguntas de la propuesta quedaron respondidas (§0.2). Siguen pendientes del dueño, sin bloquear ninguna fase:
- Recetas y gramos reales (Fase 5), reparto real de estaciones de cocina, tolerancias de caja, comisiones de Nequi, Daviplata y datáfono, impoconsumo y propina (se ajustan en Configuración).
- Si llega una impresora térmica: modelo y conexión (USB o red).
