CREATE TABLE "pos"."cash_counts" (
	"tenant_id" uuid NOT NULL,
	"shift_id" uuid,
	"denomination_cop" integer,
	"qty" integer NOT NULL,
	CONSTRAINT "cash_counts_pkey" PRIMARY KEY("shift_id","denomination_cop"),
	CONSTRAINT "cash_counts_values" CHECK ("denomination_cop" > 0 and "qty" between 0 and 100000)
);
--> statement-breakpoint
CREATE TABLE "pos"."cash_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"amount_cop" bigint NOT NULL,
	"reason" text NOT NULL,
	"source" text DEFAULT 'MANUAL' NOT NULL,
	"source_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_movements_direction" CHECK ("direction" in ('IN', 'OUT')),
	CONSTRAINT "cash_movements_amount" CHECK ("amount_cop" > 0),
	CONSTRAINT "cash_movements_source" CHECK ("source" in ('MANUAL', 'GASTO', 'NOMINA', 'ADELANTO')),
	CONSTRAINT "cash_movements_reason_len" CHECK (char_length(btrim("reason")) between 3 and 140)
);
--> statement-breakpoint
CREATE TABLE "pos"."cash_shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"opened_by" uuid NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"opening_float_cop" bigint NOT NULL,
	"closed_by" uuid,
	"closed_at" timestamp with time zone,
	"counted_cash_cop" bigint,
	"expected_cash_cop" bigint,
	"difference_cop" bigint,
	"close_notes" text,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"approval_notes" text,
	CONSTRAINT "cash_shifts_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "cash_shifts_status" CHECK ("status" in ('OPEN', 'PENDIENTE_APROBACION', 'CLOSED')),
	CONSTRAINT "cash_shifts_float" CHECK ("opening_float_cop" >= 0),
	CONSTRAINT "cash_shifts_closed_data" CHECK (("status" = 'OPEN') = ("closed_at" is null) and ("closed_at" is null) = ("counted_cash_cop" is null))
);
--> statement-breakpoint
CREATE TABLE "pos"."payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"method_id" uuid NOT NULL,
	"amount_cop" bigint NOT NULL,
	"tip_cop" bigint DEFAULT 0 NOT NULL,
	"fee_cop" bigint DEFAULT 0 NOT NULL,
	"tendered_cop" bigint,
	"change_cop" bigint,
	"reference" text,
	"request_key" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"authorized_by" uuid,
	"void_reason" text,
	CONSTRAINT "payments_amounts" CHECK ("amount_cop" >= 0 and "tip_cop" >= 0 and "amount_cop" + "tip_cop" > 0 and "fee_cop" >= 0),
	CONSTRAINT "payments_cash" CHECK ("change_cop" is null or ("tendered_cop" is not null and "tendered_cop" = "amount_cop" + "tip_cop" + "change_cop" and "change_cop" >= 0)),
	CONSTRAINT "payments_void" CHECK (("voided_at" is null) = ("void_reason" is null))
);
--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD COLUMN "discount_cop" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD COLUMN "discount_reason" text;--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD COLUMN "delivery_fee_cop" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD COLUMN "tip_cop" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD COLUMN "paid_cop" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD COLUMN "source" text DEFAULT 'APP' NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD COLUMN "paper_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD COLUMN "paper_ref" text;--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD COLUMN "delivery_phone" text;--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD COLUMN "delivery_address" text;--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD COLUMN "delivery_reference" text;--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD COLUMN "delivery_status" text;--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD COLUMN "rider_name" text;--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD COLUMN "dispatched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD COLUMN "delivered_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_paper_ref_uq" ON "pos"."orders" ("tenant_id","paper_ref") WHERE "paper_ref" is not null;--> statement-breakpoint
CREATE INDEX "cash_movements_shift_idx" ON "pos"."cash_movements" ("shift_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cash_shifts_number_uq" ON "pos"."cash_shifts" ("tenant_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "cash_shifts_open_uq" ON "pos"."cash_shifts" ("branch_id") WHERE "status" = 'OPEN';--> statement-breakpoint
CREATE INDEX "payments_order_idx" ON "pos"."payments" ("order_id");--> statement-breakpoint
CREATE INDEX "payments_shift_idx" ON "pos"."payments" ("shift_id");--> statement-breakpoint
CREATE INDEX "payments_request_idx" ON "pos"."payments" ("tenant_id","request_key");--> statement-breakpoint
ALTER TABLE "pos"."cash_counts" ADD CONSTRAINT "cash_counts_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."cash_counts" ADD CONSTRAINT "cash_counts_shift_id_fk" FOREIGN KEY ("shift_id","tenant_id") REFERENCES "pos"."cash_shifts"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."cash_movements" ADD CONSTRAINT "cash_movements_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."cash_movements" ADD CONSTRAINT "cash_movements_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."cash_movements" ADD CONSTRAINT "cash_movements_shift_id_fk" FOREIGN KEY ("shift_id","tenant_id") REFERENCES "pos"."cash_shifts"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."cash_shifts" ADD CONSTRAINT "cash_shifts_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."cash_shifts" ADD CONSTRAINT "cash_shifts_opened_by_users_id_fkey" FOREIGN KEY ("opened_by") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."cash_shifts" ADD CONSTRAINT "cash_shifts_closed_by_users_id_fkey" FOREIGN KEY ("closed_by") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."cash_shifts" ADD CONSTRAINT "cash_shifts_approved_by_users_id_fkey" FOREIGN KEY ("approved_by") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."cash_shifts" ADD CONSTRAINT "cash_shifts_branch_id_fk" FOREIGN KEY ("branch_id","tenant_id") REFERENCES "pos"."branches"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."payments" ADD CONSTRAINT "payments_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."payments" ADD CONSTRAINT "payments_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."payments" ADD CONSTRAINT "payments_voided_by_users_id_fkey" FOREIGN KEY ("voided_by") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."payments" ADD CONSTRAINT "payments_authorized_by_users_id_fkey" FOREIGN KEY ("authorized_by") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."payments" ADD CONSTRAINT "payments_order_id_fk" FOREIGN KEY ("order_id","tenant_id") REFERENCES "pos"."orders"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."payments" ADD CONSTRAINT "payments_shift_id_fk" FOREIGN KEY ("shift_id","tenant_id") REFERENCES "pos"."cash_shifts"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."payments" ADD CONSTRAINT "payments_method_id_fk" FOREIGN KEY ("method_id","tenant_id") REFERENCES "pos"."payment_methods"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD CONSTRAINT "orders_discount" CHECK ("discount_cop" >= 0 and "discount_cop" <= "total_cop" + "delivery_fee_cop" and ("discount_cop" = 0 or "discount_reason" is not null));--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD CONSTRAINT "orders_source" CHECK ("source" in ('APP', 'QR', 'MANUAL'));--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD CONSTRAINT "orders_delivery_status" CHECK ("delivery_status" in ('PENDIENTE', 'EN_CAMINO', 'ENTREGADO'));--> statement-breakpoint
ALTER TABLE "pos"."orders" ADD CONSTRAINT "orders_delivery_data" CHECK (("type" = 'DOMICILIO') = ("delivery_address" is not null and "delivery_phone" is not null and "delivery_status" is not null));--> statement-breakpoint
ALTER TABLE "pos"."orders" DROP CONSTRAINT "orders_type", ADD CONSTRAINT "orders_type" CHECK (type in ('MESA', 'LLEVAR', 'DOMICILIO'));--> statement-breakpoint
-- Escrito a mano: RLS por restaurante en la caja; los movimientos y conteos no se editan.
select pos_meta.apply_tenant_rls('pos.cash_shifts');--> statement-breakpoint
select pos_meta.apply_tenant_rls('pos.cash_counts');--> statement-breakpoint
select pos_meta.apply_tenant_rls('pos.payments');--> statement-breakpoint
select pos_meta.apply_tenant_rls('pos.cash_movements');--> statement-breakpoint
revoke update on pos.cash_movements from pos_app;--> statement-breakpoint
revoke update on pos.cash_counts from pos_app;--> statement-breakpoint
create trigger cash_movements_immutable before update or delete on pos.cash_movements
  for each row execute function pos_meta.deny_mutation();--> statement-breakpoint
create trigger cash_counts_immutable before update or delete on pos.cash_counts
  for each row execute function pos_meta.deny_mutation();
