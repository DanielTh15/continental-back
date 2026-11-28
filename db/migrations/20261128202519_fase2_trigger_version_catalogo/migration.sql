-- =====================================================================
-- Fase 2 (escrita a mano): versión del catálogo.
-- Cualquier alta o cambio en carta, adicionales, estaciones, salón o medios de pago sube
-- tenant_settings.catalog_version del restaurante. El bootstrap del mesero la usa como ETag:
-- si no cambió, el celular sigue con su copia sin descargar nada.
-- Corre con los permisos de quien hace el cambio (pos_app dentro de su restaurante): RLS aplica.
-- (Como deny_mutation, la función vive en pos_meta y pos_app no necesita acceso a ese esquema.)
-- =====================================================================

create or replace function pos_meta.bump_catalog_version() returns trigger
  language plpgsql
  as $$
begin
  update pos.tenant_settings
     set catalog_version = catalog_version + 1
   where tenant_id = new.tenant_id;
  return null;
end $$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'kitchen_stations', 'menu_categories', 'products', 'product_variants',
    'modifier_groups', 'modifiers', 'product_modifier_groups',
    'zones', 'dining_tables', 'payment_methods'
  ] loop
    execute format(
      'create trigger bump_catalog_version after insert or update on pos.%I
         for each row execute function pos_meta.bump_catalog_version()', t);
  end loop;
end $$;
