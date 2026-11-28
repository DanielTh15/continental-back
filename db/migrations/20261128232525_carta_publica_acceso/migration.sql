-- =====================================================================
-- Demo visual (escrita a mano): acceso a la carta pública.
-- El cliente no inicia sesión, así que no hay contexto y RLS no deja leer nada.
-- Esta función (del dueño) solo traduce un código público a su restaurante, y SOLO si el
-- restaurante está activo. Con ese id la API abre el contexto normal (inTenant) y lee la carta
-- con RLS, como cualquier otra petición: la función no devuelve ningún otro dato.
-- =====================================================================

create or replace function pos.public_tenant_by_code(p_code text)
  returns uuid
  language sql stable security definer
  set search_path = pg_catalog, pos
  as $$
    select t.id
      from pos.tenants t
     where t.public_code = lower(btrim(p_code))
       and t.is_active
  $$;

revoke all on function pos.public_tenant_by_code(text) from public;
grant execute on function pos.public_tenant_by_code(text) to pos_app;
