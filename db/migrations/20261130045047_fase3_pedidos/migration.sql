CREATE TABLE "pos"."order_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb,
	"actor_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pos"."order_line_modifiers" (
	"tenant_id" uuid NOT NULL,
	"line_id" uuid,
	"modifier_id" uuid,
	"name" text NOT NULL,
	"price_delta_cop" bigint NOT NULL,
	CONSTRAINT "order_line_modifiers_pkey" PRIMARY KEY("line_id","modifier_id")
);
--> statement-breakpoint
CREATE TABLE "pos"."order_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"batch" integer NOT NULL,
	"station_id" uuid,
	"variant_id" uuid NOT NULL,
	"product_name" text NOT NULL,
	"variant_name" text NOT NULL,
	"category_name" text NOT NULL,
	"qty" integer NOT NULL,
	"unit_price_cop" bigint NOT NULL,
	"modifiers_cop" bigint DEFAULT 0 NOT NULL,
	"line_total_cop" bigint NOT NULL,
	"notes" text,
	"status" text DEFAULT 'PENDIENTE' NOT NULL,
	"fired_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"delivered_by" uuid,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	"voided_after_start" boolean,
	CONSTRAINT "order_lines_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "order_lines_status" CHECK (status in ('PENDIENTE', 'PREPARANDO', 'LISTO', 'ENTREGADO', 'ANULADO')),
	CONSTRAINT "order_lines_qty" CHECK ("qty" between 1 and 99),
	CONSTRAINT "order_lines_total" CHECK ("line_total_cop" = "qty" * ("unit_price_cop" + "modifiers_cop")),
	CONSTRAINT "order_lines_notes_len" CHECK (char_length("notes") <= 140),
	CONSTRAINT "order_lines_void_reason" CHECK (("status" = 'ANULADO') = ("void_reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "pos"."order_requests" (
	"tenant_id" uuid,
	"key" uuid,
	"order_id" uuid NOT NULL,
	"batch" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_requests_pkey" PRIMARY KEY("tenant_id","key")
);
--> statement-breakpoint
CREATE TABLE "pos"."order_tables" (
	"tenant_id" uuid NOT NULL,
	"order_id" uuid,
	"table_id" uuid,
	"is_open" boolean DEFAULT true NOT NULL,
	CONSTRAINT "order_tables_pkey" PRIMARY KEY("order_id","table_id")
);
--> statement-breakpoint
CREATE TABLE "pos"."orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"type" text NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"waiter_id" uuid NOT NULL,
	"customer_name" text,
	"notes" text,
	"total_cop" bigint DEFAULT 0 NOT NULL,
	"batches" integer DEFAULT 0 NOT NULL,
	"bill_requested_at" timestamp with time zone,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "orders_type" CHECK (type in ('MESA', 'LLEVAR')),
	CONSTRAINT "orders_status" CHECK (status in ('OPEN', 'CLOSED', 'VOIDED')),
	CONSTRAINT "orders_total" CHECK ("total_cop" >= 0),
	CONSTRAINT "orders_customer_len" CHECK (char_length("customer_name") between 1 and 60),
	CONSTRAINT "orders_notes_len" CHECK (char_length("notes") <= 200),
	CONSTRAINT "orders_void_reason" CHECK (("status" = 'VOIDED') = ("void_reason" is not null))
);
--> statement-breakpoint
CREATE INDEX "order_events_order_idx" ON "pos"."order_events" ("order_id","at");--> statement-breakpoint
CREATE INDEX "order_lines_order_idx" ON "pos"."order_lines" ("order_id");--> statement-breakpoint
CREATE INDEX "order_lines_kitchen_idx" ON "pos"."order_lines" ("tenant_id","status") WHERE "status" in ('PENDIENTE', 'PREPARANDO', 'LISTO');--> statement-breakpoint
CREATE UNIQUE INDEX "order_tables_open_uq" ON "pos"."order_tables" ("table_id") WHERE "is_open";--> statement-breakpoint
CREATE UNIQUE INDEX "orders_number_uq" ON "pos"."orders" ("tenant_id","number");--> statement-breakpoint
CREATE INDEX "orders_open_idx" ON "pos"."orders" ("tenant_id","status") WHERE "status" = 'OPEN';--> statement-breakpoint
ALTER TABLE "pos"."order_events" ADD CONSTRAINT "order_events_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."order_events" ADD CONSTRAINT "order_events_actor_id_users_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."order_events" ADD CONSTRAINT "order_events_order_id_fk" FOREIGN KEY ("order_id","tenant_id") REFERENCES "pos"."orders"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."order_line_modifiers" ADD CONSTRAINT "order_line_modifiers_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."order_line_modifiers" ADD CONSTRAINT "order_line_modifiers_line_id_fk" FOREIGN KEY ("line_id","tenant_id") REFERENCES "pos"."order_lines"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."order_line_modifiers" ADD CONSTRAINT "order_line_modifiers_modifier_id_fk" FOREIGN KEY ("modifier_id","tenant_id") REFERENCES "pos"."modifiers"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."order_lines" ADD CONSTRAINT "order_lines_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."order_lines" ADD CONSTRAINT "order_lines_delivered_by_users_id_fkey" FOREIGN KEY ("delivered_by") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."order_lines" ADD CONSTRAINT "order_lines_voided_by_users_id_fkey" FOREIGN KEY ("voided_by") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."order_lines" ADD CONSTRAINT "order_lines_order_id_fk" FOREIGN KEY ("order_id","tenant_id") REFERENCES "pos"."orders"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."order_lines" ADD CONSTRAINT "order_lines_variant_id_fk" FOREIGN KEY ("variant_id","tenant_id") REFERENCES "pos"."product_variants"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."order_lines" ADD CONSTRAINT "order_lines_station_id_fk" FOREIGN KEY ("station_id","tenant_id") REFERENCES "pos"."kitchen_stations"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."order_requests" ADD CONSTRAINT "order_requests_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."order_requests" ADD CONSTRAINT "order_requests_order_id_fk" FOREIGN KEY ("order_id","tenant_id") REFERENCES "pos"."orders"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."order_tables" ADD CONSTRAINT "order_tables_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."order_tables" ADD CONSTRAINT "order_tables_order_id_fk" FOREIGN KEY ("order_id","tenant_id") REFERENCES "pos"."orders"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."order_tables" ADD CONSTRAINT "order_tables_table_id_fk" FOREIGN KEY ("table_id","tenant_id") REFERENCES "pos"."dining_tables"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD CONSTRAINT "orders_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD CONSTRAINT "orders_waiter_id_users_id_fkey" FOREIGN KEY ("waiter_id") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD CONSTRAINT "orders_voided_by_users_id_fkey" FOREIGN KEY ("voided_by") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD CONSTRAINT "orders_branch_id_fk" FOREIGN KEY ("branch_id","tenant_id") REFERENCES "pos"."branches"("id","tenant_id");--> statement-breakpoint
-- Escrito a mano: RLS por restaurante en las tablas de pedidos, y la historia del pedido no se edita.
select pos_meta.apply_tenant_rls('pos.orders');--> statement-breakpoint
select pos_meta.apply_tenant_rls('pos.order_tables');--> statement-breakpoint
select pos_meta.apply_tenant_rls('pos.order_lines');--> statement-breakpoint
select pos_meta.apply_tenant_rls('pos.order_line_modifiers');--> statement-breakpoint
select pos_meta.apply_tenant_rls('pos.order_requests');--> statement-breakpoint
select pos_meta.apply_tenant_rls('pos.order_events');--> statement-breakpoint
revoke update on pos.order_events from pos_app;--> statement-breakpoint
revoke update on pos.order_requests from pos_app;--> statement-breakpoint
create trigger order_events_immutable before update or delete on pos.order_events
  for each row execute function pos_meta.deny_mutation();
