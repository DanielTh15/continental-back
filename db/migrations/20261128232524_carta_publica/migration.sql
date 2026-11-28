ALTER TABLE "pos"."tenants" ADD COLUMN "public_code" text;--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ADD COLUMN "carta_preset" text DEFAULT 'aji' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "tenants_public_code_uq" ON "pos"."tenants" ("public_code");--> statement-breakpoint
ALTER TABLE "pos"."tenants" ADD CONSTRAINT "tenants_public_code_format" CHECK ("public_code" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length("public_code") between 3 and 40);--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ADD CONSTRAINT "tenant_themes_carta_preset" CHECK (carta_preset in ('aji'));