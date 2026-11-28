CREATE SCHEMA "pos";
--> statement-breakpoint
CREATE TYPE "pos"."role" AS ENUM('ADMIN', 'CAJERO', 'MESERO', 'COCINA');--> statement-breakpoint
CREATE TABLE "pos"."branches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"address" text,
	"phone" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "branches_tenant_code" UNIQUE("tenant_id","code"),
	CONSTRAINT "branches_id_tenant" UNIQUE("id","tenant_id")
);
--> statement-breakpoint
CREATE TABLE "pos"."memberships" (
	"user_id" uuid,
	"tenant_id" uuid,
	"branch_id" uuid NOT NULL,
	"role" "pos"."role" NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memberships_pkey" PRIMARY KEY("user_id","tenant_id")
);
--> statement-breakpoint
CREATE TABLE "pos"."tenant_settings" (
	"tenant_id" uuid PRIMARY KEY,
	"opening_float_min_cop" bigint DEFAULT 20000 NOT NULL,
	"opening_float_max_cop" bigint DEFAULT 500000 NOT NULL,
	"cash_warn_diff_cop" bigint DEFAULT 2000 NOT NULL,
	"cash_approval_diff_cop" bigint DEFAULT 20000 NOT NULL,
	"block_close_with_open_orders" boolean DEFAULT true NOT NULL,
	"tip_enabled" boolean DEFAULT false NOT NULL,
	"tip_suggested_bp" integer DEFAULT 1000 NOT NULL,
	"inc_enabled" boolean DEFAULT false NOT NULL,
	"inc_rate_bp" integer DEFAULT 800 NOT NULL,
	"kds_delayed_min" integer DEFAULT 8 NOT NULL,
	"kds_late_min" integer DEFAULT 15 NOT NULL,
	"kds_bell_enabled" boolean DEFAULT true NOT NULL,
	"kds_undo_sec" integer DEFAULT 5 NOT NULL,
	"kds_recall_min" integer DEFAULT 30 NOT NULL,
	"kds_density" text DEFAULT 'LARGE' NOT NULL,
	"kds_cook_can_mark" boolean DEFAULT false NOT NULL,
	"deplete_on" text DEFAULT 'SEND_TO_KITCHEN' NOT NULL,
	"max_recipe_depth" integer DEFAULT 5 NOT NULL,
	"delivery_fee_default_cop" bigint DEFAULT 0 NOT NULL,
	"qr_enabled" boolean DEFAULT false NOT NULL,
	"qr_ttl_min" integer DEFAULT 20 NOT NULL,
	"qr_max_pending" integer DEFAULT 15 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settings_float" CHECK ("opening_float_min_cop" >= 0 and "opening_float_max_cop" >= "opening_float_min_cop"),
	CONSTRAINT "settings_cash_diff" CHECK ("cash_warn_diff_cop" >= 0 and "cash_approval_diff_cop" >= "cash_warn_diff_cop"),
	CONSTRAINT "settings_tip" CHECK ("tip_suggested_bp" between 0 and 1000),
	CONSTRAINT "settings_inc" CHECK ("inc_rate_bp" between 0 and 10000),
	CONSTRAINT "settings_kds_times" CHECK ("kds_delayed_min" between 1 and 120 and "kds_late_min" > "kds_delayed_min" and "kds_late_min" <= 240),
	CONSTRAINT "settings_kds_undo" CHECK ("kds_undo_sec" between 0 and 60 and "kds_recall_min" between 1 and 240),
	CONSTRAINT "settings_kds_density" CHECK ("kds_density" in ('SMALL','MEDIUM','LARGE','XL')),
	CONSTRAINT "settings_deplete_on" CHECK ("deplete_on" in ('SEND_TO_KITCHEN','PAYMENT')),
	CONSTRAINT "settings_recipe_depth" CHECK ("max_recipe_depth" between 1 and 10),
	CONSTRAINT "settings_delivery_fee" CHECK ("delivery_fee_default_cop" between 0 and 200000),
	CONSTRAINT "settings_qr" CHECK ("qr_ttl_min" between 5 and 120 and "qr_max_pending" between 1 and 40)
);
--> statement-breakpoint
CREATE TABLE "pos"."tenants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" text NOT NULL,
	"legal_name" text,
	"nit" text,
	"timezone" text DEFAULT 'America/Bogota' NOT NULL,
	"currency" text DEFAULT 'COP' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"menu_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenants_name_len" CHECK (char_length(btrim("name")) between 2 and 120),
	CONSTRAINT "tenants_currency" CHECK ("currency" = 'COP')
);
--> statement-breakpoint
CREATE TABLE "pos"."users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"username" text NOT NULL,
	"email" text,
	"full_name" text NOT NULL,
	"password_hash" text NOT NULL,
	"pin_hash" text,
	"is_platform_admin" boolean DEFAULT false NOT NULL,
	"token_version" integer DEFAULT 1 NOT NULL,
	"must_change_password" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_username_format" CHECK ("username" ~ '^[a-z0-9._-]{3,30}$'),
	CONSTRAINT "users_full_name_len" CHECK (char_length(btrim("full_name")) between 2 and 80)
);
--> statement-breakpoint
CREATE TABLE "pos"."dining_tables" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"zone_id" uuid NOT NULL,
	"label" text NOT NULL,
	"seats" integer DEFAULT 4 NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"pos_x" integer,
	"pos_y" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dining_tables_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "dining_tables_label_len" CHECK (char_length(btrim("label")) between 1 and 20),
	CONSTRAINT "dining_tables_seats" CHECK ("seats" between 1 and 50)
);
--> statement-breakpoint
CREATE TABLE "pos"."kitchen_stations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"name" text NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kitchen_stations_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "kitchen_stations_name_len" CHECK (char_length(btrim("name")) between 1 and 40)
);
--> statement-breakpoint
CREATE TABLE "pos"."menu_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" text DEFAULT '#64748b' NOT NULL,
	"station_id" uuid,
	"sort" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "menu_categories_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "menu_categories_name_len" CHECK (char_length(btrim("name")) between 1 and 60),
	CONSTRAINT "menu_categories_color" CHECK ("color" ~ '^#[0-9a-fA-F]{6}$')
);
--> statement-breakpoint
CREATE TABLE "pos"."modifier_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"min_select" integer DEFAULT 0 NOT NULL,
	"max_select" integer DEFAULT 10 NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "modifier_groups_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "modifier_groups_select" CHECK ("min_select" >= 0 and "max_select" >= 1 and "max_select" >= "min_select"),
	CONSTRAINT "modifier_groups_name_len" CHECK (char_length(btrim("name")) between 1 and 60)
);
--> statement-breakpoint
CREATE TABLE "pos"."modifiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"name" text NOT NULL,
	"price_delta_cop" bigint DEFAULT 0 NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "modifiers_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "modifiers_price" CHECK ("price_delta_cop" between 0 and 1000000),
	CONSTRAINT "modifiers_name_len" CHECK (char_length(btrim("name")) between 1 and 60)
);
--> statement-breakpoint
CREATE TABLE "pos"."payment_methods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_cash" boolean DEFAULT false NOT NULL,
	"fee_bp" integer DEFAULT 0 NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_methods_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "payment_methods_fee" CHECK ("fee_bp" between 0 and 5000),
	CONSTRAINT "payment_methods_name_len" CHECK (char_length(btrim("name")) between 1 and 40)
);
--> statement-breakpoint
CREATE TABLE "pos"."product_modifier_groups" (
	"tenant_id" uuid NOT NULL,
	"product_id" uuid,
	"group_id" uuid,
	"sort" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "product_modifier_groups_pkey" PRIMARY KEY("product_id","group_id")
);
--> statement-breakpoint
CREATE TABLE "pos"."product_variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"name" text DEFAULT 'Único' NOT NULL,
	"price_cop" bigint NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_variants_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "product_variants_price" CHECK ("price_cop" between 0 and 10000000),
	CONSTRAINT "product_variants_name_len" CHECK (char_length(btrim("name")) between 1 and 40)
);
--> statement-breakpoint
CREATE TABLE "pos"."products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"sort" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"is_sold_out" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "products_name_len" CHECK (char_length(btrim("name")) between 1 and 80)
);
--> statement-breakpoint
CREATE TABLE "pos"."zones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"name" text NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "zones_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "zones_name_len" CHECK (char_length(btrim("name")) between 1 and 40)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "memberships_one_active_uq" ON "pos"."memberships" ("user_id") WHERE "is_active";--> statement-breakpoint
CREATE INDEX "memberships_tenant_idx" ON "pos"."memberships" ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_username_uq" ON "pos"."users" (lower("username"));--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_uq" ON "pos"."users" (lower("email")) WHERE "email" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "dining_tables_label_uq" ON "pos"."dining_tables" ("branch_id",lower("label"));--> statement-breakpoint
CREATE UNIQUE INDEX "menu_categories_name_uq" ON "pos"."menu_categories" ("tenant_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "modifiers_name_uq" ON "pos"."modifiers" ("group_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "payment_methods_name_uq" ON "pos"."payment_methods" ("tenant_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "product_variants_name_uq" ON "pos"."product_variants" ("product_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "products_name_uq" ON "pos"."products" ("category_id",lower("name"));--> statement-breakpoint
CREATE INDEX "products_tenant_idx" ON "pos"."products" ("tenant_id","category_id");--> statement-breakpoint
ALTER TABLE "pos"."branches" ADD CONSTRAINT "branches_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."memberships" ADD CONSTRAINT "memberships_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."memberships" ADD CONSTRAINT "memberships_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."memberships" ADD CONSTRAINT "memberships_branch_id_fk" FOREIGN KEY ("branch_id","tenant_id") REFERENCES "pos"."branches"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."tenant_settings" ADD CONSTRAINT "tenant_settings_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."dining_tables" ADD CONSTRAINT "dining_tables_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."dining_tables" ADD CONSTRAINT "dining_tables_branch_id_fk" FOREIGN KEY ("branch_id","tenant_id") REFERENCES "pos"."branches"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."dining_tables" ADD CONSTRAINT "dining_tables_zone_id_fk" FOREIGN KEY ("zone_id","tenant_id") REFERENCES "pos"."zones"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."kitchen_stations" ADD CONSTRAINT "kitchen_stations_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."kitchen_stations" ADD CONSTRAINT "kitchen_stations_branch_id_fk" FOREIGN KEY ("branch_id","tenant_id") REFERENCES "pos"."branches"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."menu_categories" ADD CONSTRAINT "menu_categories_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."menu_categories" ADD CONSTRAINT "menu_categories_station_id_fk" FOREIGN KEY ("station_id","tenant_id") REFERENCES "pos"."kitchen_stations"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."modifier_groups" ADD CONSTRAINT "modifier_groups_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."modifiers" ADD CONSTRAINT "modifiers_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."modifiers" ADD CONSTRAINT "modifiers_group_id_fk" FOREIGN KEY ("group_id","tenant_id") REFERENCES "pos"."modifier_groups"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."payment_methods" ADD CONSTRAINT "payment_methods_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."product_modifier_groups" ADD CONSTRAINT "product_modifier_groups_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."product_modifier_groups" ADD CONSTRAINT "product_modifier_groups_product_id_fk" FOREIGN KEY ("product_id","tenant_id") REFERENCES "pos"."products"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."product_modifier_groups" ADD CONSTRAINT "product_modifier_groups_group_id_fk" FOREIGN KEY ("group_id","tenant_id") REFERENCES "pos"."modifier_groups"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."product_variants" ADD CONSTRAINT "product_variants_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."product_variants" ADD CONSTRAINT "product_variants_product_id_fk" FOREIGN KEY ("product_id","tenant_id") REFERENCES "pos"."products"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."products" ADD CONSTRAINT "products_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."products" ADD CONSTRAINT "products_category_id_fk" FOREIGN KEY ("category_id","tenant_id") REFERENCES "pos"."menu_categories"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."zones" ADD CONSTRAINT "zones_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."zones" ADD CONSTRAINT "zones_branch_id_fk" FOREIGN KEY ("branch_id","tenant_id") REFERENCES "pos"."branches"("id","tenant_id");