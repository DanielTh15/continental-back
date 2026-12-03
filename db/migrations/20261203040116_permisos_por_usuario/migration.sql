ALTER TABLE "pos"."memberships" ADD COLUMN "permissions" jsonb DEFAULT '{}' NOT NULL;--> statement-breakpoint
-- Escrito a mano: la identidad de cada petición trae también las excepciones de permisos de la persona.
-- Cambia el tipo de retorno, así que hay que borrarla y crearla de nuevo (con sus permisos).
drop function pos.auth_principal(uuid);
--> statement-breakpoint
create function pos.auth_principal(p_user uuid)
  returns table (
    user_id uuid, username text, full_name text, is_active boolean, is_platform_admin boolean,
    token_version integer, must_change_password boolean,
    tenant_id uuid, branch_id uuid, role text, permissions jsonb, tenant_name text, tenant_active boolean,
    support_tenant_id uuid, support_tenant_name text, support_tenant_active boolean, support_expires_at timestamptz
  )
  language sql stable security definer
  set search_path = pg_catalog, pos
  as $$
    select u.id, u.username, u.full_name, u.is_active, u.is_platform_admin,
           u.token_version, u.must_change_password,
           m.tenant_id, m.branch_id, m.role::text, coalesce(m.permissions, '{}'::jsonb), t.name, t.is_active,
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
--> statement-breakpoint
revoke all on function pos.auth_principal(uuid) from public;
--> statement-breakpoint
grant execute on function pos.auth_principal(uuid) to pos_app;
