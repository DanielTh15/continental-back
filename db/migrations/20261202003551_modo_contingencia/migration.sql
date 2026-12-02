CREATE TABLE "pos"."contingency_days" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"status" text DEFAULT 'BORRADOR' NOT NULL,
	"day" date NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone NOT NULL,
	"opening_float_cop" bigint DEFAULT 0 NOT NULL,
	"counted_cash_cop" bigint,
	"notes" text,
	"data" jsonb DEFAULT '{}' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"loaded_by" uuid,
	"loaded_at" timestamp with time zone,
	"shift_id" uuid,
	CONSTRAINT "contingency_days_status" CHECK ("status" in ('BORRADOR', 'CARGADA', 'DESCARTADA')),
	CONSTRAINT "contingency_days_loaded" CHECK (("status" = 'CARGADA') = ("loaded_at" is not null)),
	CONSTRAINT "contingency_days_hours" CHECK ("closed_at" >= "opened_at"),
	CONSTRAINT "contingency_days_float" CHECK ("opening_float_cop" >= 0)
);
--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD COLUMN "contingency_day_id" uuid;--> statement-breakpoint
ALTER TABLE "pos"."cash_shifts" ADD COLUMN "contingency_day_id" uuid;--> statement-breakpoint
ALTER TABLE "pos"."inventory_moves" ADD COLUMN "contingency_day_id" uuid;--> statement-breakpoint
ALTER TABLE "pos"."expenses" ADD COLUMN "contingency_day_id" uuid;--> statement-breakpoint
CREATE INDEX "contingency_days_day_idx" ON "pos"."contingency_days" ("tenant_id","day");--> statement-breakpoint
ALTER TABLE "pos"."contingency_days" ADD CONSTRAINT "contingency_days_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."contingency_days" ADD CONSTRAINT "contingency_days_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."contingency_days" ADD CONSTRAINT "contingency_days_loaded_by_users_id_fkey" FOREIGN KEY ("loaded_by") REFERENCES "pos"."users"("id");--> statement-breakpoint
-- Escrito a mano: RLS por restaurante.
select pos_meta.apply_tenant_rls('pos.contingency_days');
