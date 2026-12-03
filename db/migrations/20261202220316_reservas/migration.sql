CREATE TABLE "pos"."reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"table_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"customer_name" text NOT NULL,
	"phone" text NOT NULL,
	"party_size" integer NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'PENDIENTE' NOT NULL,
	"notes" text,
	"client_key" uuid NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reservations_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "reservations_status" CHECK ("status" in ('PENDIENTE', 'CONFIRMADA', 'LLEGO', 'CANCELADA', 'NO_VINO')),
	CONSTRAINT "reservations_times" CHECK ("ends_at" > "starts_at"),
	CONSTRAINT "reservations_party" CHECK ("party_size" between 1 and 50),
	CONSTRAINT "reservations_texts" CHECK (char_length("customer_name") between 2 and 80 and char_length("phone") <= 20 and ("notes" is null or char_length("notes") <= 200))
);
--> statement-breakpoint
ALTER TABLE "pos"."tenant_settings" ADD COLUMN "reservations_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."tenant_settings" ADD COLUMN "reservation_min_advance_min" integer DEFAULT 120 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."tenant_settings" ADD COLUMN "reservation_duration_min" integer DEFAULT 120 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."tenant_settings" ADD COLUMN "reservation_max_days" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."tenant_settings" ADD COLUMN "reservation_open_time" text DEFAULT '12:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."tenant_settings" ADD COLUMN "reservation_close_time" text DEFAULT '21:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."tenant_settings" ADD COLUMN "reservation_days" text DEFAULT '0123456' NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."tenant_settings" ADD COLUMN "reservation_slot_min" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."tenant_settings" ADD COLUMN "reservation_max_party" integer DEFAULT 12 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."tenant_settings" ADD COLUMN "reservation_arrive_before_min" integer DEFAULT 15 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "reservations_client_key_uq" ON "pos"."reservations" ("tenant_id","client_key");--> statement-breakpoint
CREATE UNIQUE INDEX "reservations_number_uq" ON "pos"."reservations" ("tenant_id","number");--> statement-breakpoint
CREATE INDEX "reservations_starts_idx" ON "pos"."reservations" ("tenant_id","starts_at");--> statement-breakpoint
ALTER TABLE "pos"."reservations" ADD CONSTRAINT "reservations_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."reservations" ADD CONSTRAINT "reservations_table_id_fk" FOREIGN KEY ("table_id","tenant_id") REFERENCES "pos"."dining_tables"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."tenant_settings" ADD CONSTRAINT "settings_reservations" CHECK ("reservation_min_advance_min" between 0 and 10080 and "reservation_duration_min" between 30 and 480 and "reservation_max_days" between 1 and 180 and "reservation_open_time" ~ '^[0-2][0-9]:[0-5][0-9]$' and "reservation_close_time" ~ '^[0-2][0-9]:[0-5][0-9]$' and "reservation_close_time" > "reservation_open_time" and "reservation_days" ~ '^[0-6]*$' and "reservation_slot_min" between 10 and 120 and "reservation_max_party" between 1 and 50 and "reservation_arrive_before_min" between 0 and 120);--> statement-breakpoint
-- Escrito a mano: RLS por restaurante.
select pos_meta.apply_tenant_rls('pos.reservations');
