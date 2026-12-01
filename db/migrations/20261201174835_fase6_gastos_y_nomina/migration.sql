CREATE TABLE "pos"."employees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" text DEFAULT '' NOT NULL,
	"daily_pay_cop" bigint DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employees_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "employees_pay" CHECK ("daily_pay_cop" >= 0),
	CONSTRAINT "employees_name_len" CHECK (char_length(btrim("name")) between 1 and 60)
);
--> statement-breakpoint
CREATE TABLE "pos"."expenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"category" text NOT NULL,
	"description" text NOT NULL,
	"amount_cop" bigint NOT NULL,
	"paid_from" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	CONSTRAINT "expenses_amount" CHECK ("amount_cop" > 0),
	CONSTRAINT "expenses_paid_from" CHECK ("paid_from" in ('CAJA', 'OTRO')),
	CONSTRAINT "expenses_void" CHECK (("voided_at" is null) = ("void_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "pos"."payroll_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_cop" bigint NOT NULL,
	"days" integer,
	"note" text,
	"paid_from" text DEFAULT 'OTRO' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_entries_kind" CHECK ("kind" in ('PAGO', 'ADELANTO', 'DESCUENTO')),
	CONSTRAINT "payroll_entries_amount" CHECK ("amount_cop" > 0),
	CONSTRAINT "payroll_entries_paid_from" CHECK ("paid_from" in ('CAJA', 'OTRO'))
);
--> statement-breakpoint
CREATE INDEX "expenses_created_idx" ON "pos"."expenses" ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "payroll_employee_idx" ON "pos"."payroll_entries" ("employee_id","created_at");--> statement-breakpoint
ALTER TABLE "pos"."employees" ADD CONSTRAINT "employees_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."expenses" ADD CONSTRAINT "expenses_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."expenses" ADD CONSTRAINT "expenses_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."expenses" ADD CONSTRAINT "expenses_voided_by_users_id_fkey" FOREIGN KEY ("voided_by") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."payroll_entries" ADD CONSTRAINT "payroll_entries_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."payroll_entries" ADD CONSTRAINT "payroll_entries_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."payroll_entries" ADD CONSTRAINT "payroll_entries_employee_id_fk" FOREIGN KEY ("employee_id","tenant_id") REFERENCES "pos"."employees"("id","tenant_id");--> statement-breakpoint
-- Escrito a mano: RLS por restaurante; el libro de nómina no se edita ni se borra.
select pos_meta.apply_tenant_rls('pos.expenses');--> statement-breakpoint
select pos_meta.apply_tenant_rls('pos.employees');--> statement-breakpoint
select pos_meta.apply_tenant_rls('pos.payroll_entries');--> statement-breakpoint
revoke update on pos.payroll_entries from pos_app;--> statement-breakpoint
create trigger payroll_entries_immutable before update or delete on pos.payroll_entries
  for each row execute function pos_meta.deny_mutation();
