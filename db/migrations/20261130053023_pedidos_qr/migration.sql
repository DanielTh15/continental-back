CREATE TABLE "pos"."qr_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"table_id" uuid,
	"customer_name" text,
	"lines" jsonb NOT NULL,
	"total_cop" bigint NOT NULL,
	"status" text DEFAULT 'PENDIENTE' NOT NULL,
	"client_key" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"order_id" uuid,
	"reject_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qr_requests_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "qr_requests_status" CHECK (status in ('PENDIENTE', 'APROBADO', 'RECHAZADO')),
	CONSTRAINT "qr_requests_total" CHECK ("total_cop" >= 0),
	CONSTRAINT "qr_requests_customer_len" CHECK (char_length("customer_name") <= 80)
);
--> statement-breakpoint
ALTER TABLE "pos"."dining_tables" ADD COLUMN "qr_token" text DEFAULT substr(md5(random()::text || clock_timestamp()::text), 1, 12) NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "dining_tables_qr_token_uq" ON "pos"."dining_tables" ("tenant_id","qr_token");--> statement-breakpoint
CREATE UNIQUE INDEX "qr_requests_client_key_uq" ON "pos"."qr_requests" ("tenant_id","client_key");--> statement-breakpoint
CREATE INDEX "qr_requests_pending_idx" ON "pos"."qr_requests" ("tenant_id","status","expires_at");--> statement-breakpoint
ALTER TABLE "pos"."qr_requests" ADD CONSTRAINT "qr_requests_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."qr_requests" ADD CONSTRAINT "qr_requests_table_id_fk" FOREIGN KEY ("table_id","tenant_id") REFERENCES "pos"."dining_tables"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."qr_requests" ADD CONSTRAINT "qr_requests_order_id_fk" FOREIGN KEY ("order_id","tenant_id") REFERENCES "pos"."orders"("id","tenant_id");--> statement-breakpoint
-- Escrito a mano: RLS por restaurante (la API no borra: la solicitud queda aprobada o rechazada).
select pos_meta.apply_tenant_rls('pos.qr_requests');
