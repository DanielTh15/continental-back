-- =====================================================================
-- RLS y permisos (migración escrita a mano).
--
-- * La API entra como pos_app, que NO es dueño de las tablas: RLS aplica de verdad.
-- * pos_app puede leer, insertar y actualizar; NUNCA borrar (nada se borra: se anula o desactiva).
-- * Cada transacción de la API fija el contexto con set_config('app.tenant_id', ..., true).
--   Sin contexto, una tabla de restaurante devuelve 0 filas.
-- * Toda tabla nueva con tenant_id debe llamar pos_meta.apply_tenant_rls('pos.<tabla>') en su
--   migración; una prueba automática falla si alguna queda sin RLS.
-- =====================================================================

-- Las funciones nacen ejecutables por PUBLIC: se quita de forma global (sin IN SCHEMA).
alter default privileges for role pos_owner revoke execute on functions from public;

revoke all on schema pos from public;
grant usage on schema pos to pos_app;

-- Contexto de la petición (lo fija la API en cada transacción).
create or replace function pos.current_tenant_id() returns uuid
  language sql stable parallel safe
  as $$ select nullif(current_setting('app.tenant_id', true), '')::uuid $$;

create or replace function pos.current_user_id() returns uuid
  language sql stable parallel safe
  as $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;

grant execute on function pos.current_tenant_id(), pos.current_user_id() to pos_app;

-- Permisos de la API: sin DELETE ni TRUNCATE.
grant select, insert, update on all tables in schema pos to pos_app;
alter default privileges for role pos_owner in schema pos grant select, insert, update on tables to pos_app;
alter default privileges for role pos_owner in schema pos grant usage, select on sequences to pos_app;

-- Ayudante para las migraciones: activa RLS con la política estándar "solo mi restaurante".
create schema if not exists pos_meta;
revoke all on schema pos_meta from public;

create or replace function pos_meta.apply_tenant_rls(p_table regclass) returns void
  language plpgsql
  as $$
begin
  execute format('alter table %s enable row level security', p_table);
  execute format('drop policy if exists tenant_isolation on %s', p_table);
  execute format(
    'create policy tenant_isolation on %s using (tenant_id = pos.current_tenant_id()) with check (tenant_id = pos.current_tenant_id())',
    p_table);
end $$;

select pos_meta.apply_tenant_rls(t)
  from unnest(array[
    'pos.branches', 'pos.tenant_settings',
    'pos.kitchen_stations', 'pos.menu_categories', 'pos.products', 'pos.product_variants',
    'pos.modifier_groups', 'pos.modifiers', 'pos.product_modifier_groups',
    'pos.zones', 'pos.dining_tables', 'pos.payment_methods'
  ]::regclass[]) as t;

-- Restaurante: solo el del contexto. (El panel del super administrador llega en la Fase 1.)
alter table pos.tenants enable row level security;
create policy tenant_self on pos.tenants
  using (id = pos.current_tenant_id())
  with check (id = pos.current_tenant_id());

-- Membresías: las del restaurante del contexto, o las propias (para iniciar sesión).
alter table pos.memberships enable row level security;
create policy membership_visibility on pos.memberships
  using (tenant_id = pos.current_tenant_id() or user_id = pos.current_user_id())
  with check (tenant_id = pos.current_tenant_id());

-- Personas: uno mismo y quienes trabajan en el restaurante del contexto.
-- (El login por usuario y la creación de personal se cierran en la Fase 1.)
alter table pos.users enable row level security;
create policy user_visibility on pos.users
  using (
    id = pos.current_user_id()
    or exists (select 1 from pos.memberships m
                where m.user_id = users.id and m.tenant_id = pos.current_tenant_id()))
  with check (true);
