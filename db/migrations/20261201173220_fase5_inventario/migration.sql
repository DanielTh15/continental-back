CREATE TABLE "pos"."ingredients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"unit" text NOT NULL,
	"min_qty" integer DEFAULT 0 NOT NULL,
	"unit_cost_milli" bigint DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ingredients_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "ingredients_unit" CHECK ("unit" in ('g', 'ml', 'und')),
	CONSTRAINT "ingredients_min" CHECK ("min_qty" >= 0),
	CONSTRAINT "ingredients_cost" CHECK ("unit_cost_milli" >= 0),
	CONSTRAINT "ingredients_name_len" CHECK (char_length(btrim("name")) between 1 and 60)
);
--> statement-breakpoint
CREATE TABLE "pos"."inventory_moves" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"qty" integer NOT NULL,
	"cost_milli" bigint DEFAULT 0 NOT NULL,
	"order_line_id" uuid,
	"note" text,
	"expires_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_moves_kind" CHECK ("kind" in ('COMPRA', 'VENTA', 'REVERSA', 'MERMA', 'AJUSTE')),
	CONSTRAINT "inventory_moves_qty" CHECK ("qty" <> 0),
	CONSTRAINT "inventory_moves_sign" CHECK (("kind" in ('COMPRA', 'REVERSA') and "qty" > 0) or ("kind" in ('VENTA', 'MERMA') and "qty" < 0) or "kind" = 'AJUSTE'),
	CONSTRAINT "inventory_moves_line" CHECK (("kind" in ('VENTA', 'REVERSA')) = ("order_line_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "pos"."recipe_items" (
	"tenant_id" uuid NOT NULL,
	"variant_id" uuid,
	"ingredient_id" uuid,
	"qty" integer NOT NULL,
	CONSTRAINT "recipe_items_pkey" PRIMARY KEY("variant_id","ingredient_id"),
	CONSTRAINT "recipe_items_qty" CHECK ("qty" between 1 and 1000000)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ingredients_name_uq" ON "pos"."ingredients" ("tenant_id",lower("name"));--> statement-breakpoint
CREATE INDEX "inventory_moves_ingredient_idx" ON "pos"."inventory_moves" ("ingredient_id","created_at");--> statement-breakpoint
CREATE INDEX "inventory_moves_line_idx" ON "pos"."inventory_moves" ("order_line_id");--> statement-breakpoint
ALTER TABLE "pos"."ingredients" ADD CONSTRAINT "ingredients_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."inventory_moves" ADD CONSTRAINT "inventory_moves_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."inventory_moves" ADD CONSTRAINT "inventory_moves_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."inventory_moves" ADD CONSTRAINT "inventory_moves_ingredient_id_fk" FOREIGN KEY ("ingredient_id","tenant_id") REFERENCES "pos"."ingredients"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."recipe_items" ADD CONSTRAINT "recipe_items_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."recipe_items" ADD CONSTRAINT "recipe_items_variant_id_fk" FOREIGN KEY ("variant_id","tenant_id") REFERENCES "pos"."product_variants"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."recipe_items" ADD CONSTRAINT "recipe_items_ingredient_id_fk" FOREIGN KEY ("ingredient_id","tenant_id") REFERENCES "pos"."ingredients"("id","tenant_id");--> statement-breakpoint
-- Escrito a mano: RLS por restaurante; el libro del inventario no se edita ni se borra.
select pos_meta.apply_tenant_rls('pos.ingredients');--> statement-breakpoint
select pos_meta.apply_tenant_rls('pos.recipe_items');--> statement-breakpoint
select pos_meta.apply_tenant_rls('pos.inventory_moves');--> statement-breakpoint
revoke update on pos.inventory_moves from pos_app;--> statement-breakpoint
grant delete on pos.recipe_items to pos_app;--> statement-breakpoint
create trigger inventory_moves_immutable before update or delete on pos.inventory_moves
  for each row execute function pos_meta.deny_mutation();
