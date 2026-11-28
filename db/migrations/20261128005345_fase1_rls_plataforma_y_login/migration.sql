-- =====================================================================
-- Fase 1 (escrita a mano): contexto de plataforma, RLS de las tablas nuevas,
-- auditoría inmutable, refresh tokens y las dos funciones del login.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Contexto de plataforma: lo fija la API SOLO en las operaciones del super
-- administrador (inPlatform()), después de comprobar su rol. Abre restaurantes,
-- sedes, configuración, tema, membresías, personas, soporte y auditoría.
-- ---------------------------------------------------------------------
create or replace function pos.is_platform() returns boolean
  language sql stable parallel safe
  as $$ select coalesce(current_setting('app.platform', true), '') = 'on' $$;
grant execute on function pos.is_platform() to pos_app;

-- Tablas nuevas con la política estándar "solo mi restaurante".
select pos_meta.apply_tenant_rls('pos.tenant_themes');
select pos_meta.apply_tenant_rls('pos.support_sessions');

-- Auditoría: cada restaurante lee y escribe la suya; la plataforma, todas (tenant_id nulo incluido).
alter table pos.audit_events enable row level security;
create policy tenant_isolation on pos.audit_events
  using (tenant_id = pos.current_tenant_id())
  with check (tenant_id = pos.current_tenant_id());

-- Acceso de plataforma (las políticas permisivas se suman con OR a las de cada restaurante).
do $$
declare t text;
begin
  foreach t in array array['tenants', 'branches', 'tenant_settings', 'tenant_themes', 'memberships',
                           'users', 'support_sessions', 'audit_events']
  loop
    execute format('create policy platform_access on pos.%I using (pos.is_platform()) with check (pos.is_platform())', t);
  end loop;
end $$;

-- La auditoría no se edita ni se borra, ni siquiera el dueño.
create or replace function pos_meta.deny_mutation() returns trigger
  language plpgsql
  as $$
begin
  raise exception 'Registro inmutable: % no admite %', tg_table_name, tg_op using errcode = '42501';
end $$;

create trigger audit_events_immutable before update or delete on pos.audit_events
  for each row execute function pos_meta.deny_mutation();
revoke update on pos.audit_events from pos_app;

-- ---------------------------------------------------------------------
-- Refresh tokens (esquema pos_auth): la API lee, inserta y actualiza; nunca borra.
-- ---------------------------------------------------------------------
revoke all on schema pos_auth from public;
grant usage on schema pos_auth to pos_app;
grant select, insert, update on all tables in schema pos_auth to pos_app;
alter default privileges for role pos_owner in schema pos_auth grant select, insert, update on tables to pos_app;

-- ---------------------------------------------------------------------
-- Login. Antes de iniciar sesión no hay contexto, así que RLS no deja leer a nadie.
-- Estas dos funciones (del dueño) devuelven SOLO lo necesario y nada más.
-- ---------------------------------------------------------------------

-- Credenciales por usuario (para comparar la clave). Nada de restaurante ni datos personales.
create or replace function pos.auth_login_lookup(p_username text)
  returns table (user_id uuid, password_hash text, is_active boolean)
  language sql stable security definer
  set search_path = pg_catalog, pos
  as $$
    select u.id, u.password_hash, u.is_active
      from pos.users u
     where lower(u.username) = lower(btrim(p_username))
  $$;

-- Quién es la persona en cada petición: datos de la persona, su membresía activa y,
-- si es super administrador, su sesión de soporte vigente. Una sola consulta.
create or replace function pos.auth_principal(p_user uuid)
  returns table (
    user_id uuid, username text, full_name text, is_active boolean, is_platform_admin boolean,
    token_version integer, must_change_password boolean,
    tenant_id uuid, branch_id uuid, role text, tenant_name text, tenant_active boolean,
    support_tenant_id uuid, support_tenant_name text, support_tenant_active boolean, support_expires_at timestamptz
  )
  language sql stable security definer
  set search_path = pg_catalog, pos
  as $$
    select u.id, u.username, u.full_name, u.is_active, u.is_platform_admin,
           u.token_version, u.must_change_password,
           m.tenant_id, m.branch_id, m.role::text, t.name, t.is_active,
           s.tenant_id, st.name, st.is_active, s.expires_at
      from pos.users u
      left join pos.memberships m on m.user_id = u.id and m.is_active
      left join pos.tenants t on t.id = m.tenant_id
      left join lateral (
        select ss.tenant_id, ss.expires_at
          from pos.support_sessions ss
         where ss.user_id = u.id and u.is_platform_admin
           and ss.ended_at is null and ss.expires_at > now()
         order by ss.started_at desc
         limit 1
      ) s on true
      left join pos.tenants st on st.id = s.tenant_id
     where u.id = p_user
  $$;

revoke all on function pos.auth_login_lookup(text), pos.auth_principal(uuid) from public;
grant execute on function pos.auth_login_lookup(text), pos.auth_principal(uuid) to pos_app;
