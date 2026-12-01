CREATE TABLE "pos"."customer_sessions" (
	"token_hash" text,
	"tenant_id" uuid,
	"customer_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_sessions_pkey" PRIMARY KEY("tenant_id","token_hash")
);
--> statement-breakpoint
CREATE TABLE "pos"."customers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"address" text,
	"pin_hash" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "customers_phone" CHECK ("phone" ~ '^3[0-9]{9}$'),
	CONSTRAINT "customers_name_len" CHECK (char_length(btrim("name")) between 2 and 80),
	CONSTRAINT "customers_address_len" CHECK (char_length("address") <= 160)
);
--> statement-breakpoint
CREATE TABLE "pos"."loyalty_codes" (
	"tenant_id" uuid,
	"code" text,
	"customer_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_codes_pkey" PRIMARY KEY("tenant_id","code"),
	CONSTRAINT "loyalty_codes_code" CHECK ("code" ~ '^[A-Z2-9]{8}$')
);
--> statement-breakpoint
CREATE TABLE "pos"."loyalty_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"points" integer NOT NULL,
	"amount_cop" bigint DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone,
	"note" text,
	"by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_entries_kind" CHECK ("kind" in ('ACUMULA', 'CANJE', 'AJUSTE')),
	CONSTRAINT "loyalty_entries_sign" CHECK (("kind" = 'ACUMULA' and "points" > 0) or ("kind" = 'CANJE' and "points" < 0) or ("kind" = 'AJUSTE' and "points" <> 0)),
	CONSTRAINT "loyalty_entries_note_len" CHECK (char_length("note") <= 140)
);
--> statement-breakpoint
CREATE TABLE "pos"."loyalty_settings" (
	"tenant_id" uuid PRIMARY KEY,
	"enabled" boolean DEFAULT false NOT NULL,
	"cop_per_point" bigint DEFAULT 1000 NOT NULL,
	"point_value_cop" bigint DEFAULT 10 NOT NULL,
	"expiry_months" integer DEFAULT 12 NOT NULL,
	"min_redeem_points" integer DEFAULT 100 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_settings_ranges" CHECK ("cop_per_point" between 1 and 1000000 and "point_value_cop" between 1 and 100000
        and "expiry_months" between 0 and 120 and "min_redeem_points" between 1 and 1000000)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "customers_phone_uq" ON "pos"."customers" ("tenant_id","phone");--> statement-breakpoint
CREATE INDEX "loyalty_entries_customer_idx" ON "pos"."loyalty_entries" ("customer_id","created_at");--> statement-breakpoint
ALTER TABLE "pos"."customer_sessions" ADD CONSTRAINT "customer_sessions_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."customer_sessions" ADD CONSTRAINT "customer_sessions_customer_id_fk" FOREIGN KEY ("customer_id","tenant_id") REFERENCES "pos"."customers"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."customers" ADD CONSTRAINT "customers_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."loyalty_codes" ADD CONSTRAINT "loyalty_codes_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."loyalty_codes" ADD CONSTRAINT "loyalty_codes_customer_id_fk" FOREIGN KEY ("customer_id","tenant_id") REFERENCES "pos"."customers"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."loyalty_entries" ADD CONSTRAINT "loyalty_entries_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."loyalty_entries" ADD CONSTRAINT "loyalty_entries_customer_id_fk" FOREIGN KEY ("customer_id","tenant_id") REFERENCES "pos"."customers"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."loyalty_entries" ADD CONSTRAINT "loyalty_entries_by_user_fk" FOREIGN KEY ("by_user_id") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."loyalty_settings" ADD CONSTRAINT "loyalty_settings_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
-- Escrito a mano: RLS por restaurante; los movimientos de puntos no se editan ni se borran.
select pos_meta.apply_tenant_rls('pos.loyalty_settings');--> statement-breakpoint
select pos_meta.apply_tenant_rls('pos.customers');--> statement-breakpoint
select pos_meta.apply_tenant_rls('pos.customer_sessions');--> statement-breakpoint
select pos_meta.apply_tenant_rls('pos.loyalty_codes');--> statement-breakpoint
select pos_meta.apply_tenant_rls('pos.loyalty_entries');--> statement-breakpoint
revoke update on pos.loyalty_entries from pos_app;--> statement-breakpoint
create trigger loyalty_entries_immutable before update or delete on pos.loyalty_entries
  for each row execute function pos_meta.deny_mutation();--> statement-breakpoint
-- Cerrar sesión borra la sesión del cliente (es lo único que la API borra aquí).
grant delete on pos.customer_sessions to pos_app;--> statement-breakpoint
-- Cada restaurante existente arranca con su fila de reglas (apagado).
insert into pos.loyalty_settings (tenant_id) select id from pos.tenants on conflict do nothing;
