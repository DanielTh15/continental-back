CREATE TABLE "pos"."discount_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"percent" integer NOT NULL,
	"max_uses" integer NOT NULL,
	"used_count" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discount_codes_id_tenant" UNIQUE("id","tenant_id"),
	CONSTRAINT "discount_codes_percent" CHECK ("percent" between 1 and 100),
	CONSTRAINT "discount_codes_uses" CHECK ("max_uses" >= 1 and "used_count" >= 0 and "used_count" <= "max_uses"),
	CONSTRAINT "discount_codes_code" CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_-]{2,23}$')
);
--> statement-breakpoint
ALTER TABLE "pos"."products" ADD COLUMN "promo_kind" text;--> statement-breakpoint
ALTER TABLE "pos"."products" ADD COLUMN "promo_pct" smallint;--> statement-breakpoint
ALTER TABLE "pos"."qr_requests" ADD COLUMN "discount_code_id" uuid;--> statement-breakpoint
ALTER TABLE "pos"."qr_requests" ADD COLUMN "discount_code" text;--> statement-breakpoint
ALTER TABLE "pos"."qr_requests" ADD COLUMN "discount_pct" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."qr_requests" ADD COLUMN "discount_cop" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "discount_codes_code_uq" ON "pos"."discount_codes" ("tenant_id","code");--> statement-breakpoint
ALTER TABLE "pos"."discount_codes" ADD CONSTRAINT "discount_codes_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."qr_requests" ADD CONSTRAINT "qr_requests_discount_code_fk" FOREIGN KEY ("discount_code_id","tenant_id") REFERENCES "pos"."discount_codes"("id","tenant_id");--> statement-breakpoint
ALTER TABLE "pos"."products" ADD CONSTRAINT "products_promo" CHECK (("promo_kind" is null and "promo_pct" is null) or ("promo_kind" in ('DOS_X_UNO', 'COMBO') and "promo_pct" is null) or ("promo_kind" = 'DESCUENTO' and "promo_pct" between 1 and 90));--> statement-breakpoint
ALTER TABLE "pos"."qr_requests" ADD CONSTRAINT "qr_requests_discount" CHECK ("discount_pct" between 0 and 100 and "discount_cop" >= 0 and "discount_cop" <= "total_cop" and ("discount_code_id" is null) = ("discount_pct" = 0));--> statement-breakpoint
-- Escrito a mano: RLS por restaurante.
select pos_meta.apply_tenant_rls('pos.discount_codes');
