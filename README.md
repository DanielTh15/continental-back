# pos-api

API del POS de restaurante: NestJS 12 + PostgreSQL 16 + Drizzle ORM. El plan completo está en [`../PLAN.md`](../PLAN.md).

**Estado: Fase 0** (entorno, base local, semillas). Todavía no hay login ni endpoints de negocio.

## Requisitos

- Node 26 (`node -v`).
- PostgreSQL 16 local con dos roles y dos bases:
  - `pos_owner`: dueño de las bases `pos_dev` y `pos_test`. Corre migraciones y semillas.
  - `pos_app`: la API se conecta con este. **No es dueño de las tablas**, así que RLS aplica de verdad.

## Primer arranque

```bash
cp .env.example .env      # y poner las claves de pos_app y pos_owner
npm ci
npm run db:fresh          # reinicia pos_dev, aplica migraciones y siembra el restaurante DEMO
npm run start:dev         # http://localhost:3000/health  y  /ready
```

## Comandos

| Comando | Qué hace |
|---|---|
| `npm run start:dev` | API con recarga en caliente (lee `.env`). |
| `npm run db:fresh` | `db:reset` + `db:seed`. **Borra** `pos_dev` y la deja con el DEMO. |
| `npm run db:reset` | Borra el esquema y aplica todas las migraciones. Solo corre contra `pos_dev`/`pos_test` locales. |
| `npm run db:migrate` | Aplica las migraciones pendientes (sin borrar nada). |
| `npm run db:seed` | Siembra el DEMO. Si ya existe, no hace nada. |
| `npm run db:generate -- --name=<cambio>` | Genera la migración SQL a partir del esquema (`src/core/db/schema`). Revisa el SQL antes de aplicarlo. |
| `npm run carta:importar` | Convierte `db/seeds/carta/carta-original.xlsx` en `carta.json`. Falla si el Excel cambió de forma. |
| `npm test` | Pruebas unitarias (sin base). |
| `npm run test:int` | Pruebas de integración contra `pos_test` (la reinician primero). |
| `npm run check` | Tipos + lint + todas las pruebas + build. Debe quedar en verde antes de cerrar una fase. |

## Usuarios del DEMO (solo local)

Clave: la de `SEED_PASSWORD` en `.env` (por defecto `Demo1234!`).

| Usuario | Rol |
|---|---|
| `super` | Super administrador (plataforma) |
| `admin` | Administrador |
| `cajero` | Cajero |
| `mesero` | Mesero |
| `cocina` | Cocina |

## Reglas que el código hace cumplir

- **RLS en toda tabla** del esquema `pos`. Cada transacción de la API fija `app.tenant_id` con `inTenant()` (`src/core/db/tx.ts`); sin contexto no se ve nada. Una prueba falla si una tabla nueva queda sin RLS. En la migración de cada tabla nueva: `select pos_meta.apply_tenant_rls('pos.<tabla>');`.
- **La API no arranca con un rol que salte RLS**: superusuario, `BYPASSRLS` o dueño de las tablas (`src/core/db/role-check.ts`, probado en `test/db-role.int-spec.ts`).
- **Nada se borra**: `pos_app` no tiene `DELETE` ni `TRUNCATE`.
- **Dinero** en pesos enteros (`bigint` → `number` exacto) y porcentajes en puntos básicos. Redondeo único en `src/core/money/money.ts`.
- **Fechas**: `timestamptz` en UTC. El día de negocio se calcula con la zona del restaurante (`America/Bogota`) en `src/core/time/business-day.ts`.
- **Errores**: `{ code, message, details?, requestId }` en español sencillo (`src/core/errors`).

## Estructura

```
src/
  core/        config · db (esquema, conexión, RLS, transacciones) · errors · money · time · ids
  health/      /health (vida) y /ready (base)
db/
  migrations/  SQL generado por drizzle-kit + SQL escrito a mano (RLS, permisos)
  seeds/       semilla del DEMO y carta del Excel (carta-original.xlsx → carta.json)
  tools/       migrar y reiniciar
scripts/       importar-carta-excel
test/          integración contra pos_test
```
