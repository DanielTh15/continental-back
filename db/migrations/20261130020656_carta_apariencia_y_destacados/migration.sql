ALTER TABLE "pos"."tenant_themes" DROP CONSTRAINT "tenant_themes_carta_preset";--> statement-breakpoint
ALTER TABLE "pos"."products" ADD COLUMN "featured_rank" smallint;--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ADD COLUMN "carta_fondo" text DEFAULT 'clara' NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ADD COLUMN "carta_color" text DEFAULT 'tomate' NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" DROP COLUMN "carta_preset";--> statement-breakpoint
CREATE UNIQUE INDEX "products_featured_uq" ON "pos"."products" ("tenant_id","featured_rank") WHERE "featured_rank" is not null;--> statement-breakpoint
ALTER TABLE "pos"."products" ADD CONSTRAINT "products_featured_rank" CHECK ("featured_rank" between 1 and 5);--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ADD CONSTRAINT "tenant_themes_carta_fondo" CHECK (carta_fondo in ('clara', 'gris', 'vainilla', 'oscura'));--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ADD CONSTRAINT "tenant_themes_carta_color" CHECK (carta_color in ('tomate', 'naranja', 'verde', 'azul') or carta_color ~ '^#[0-9a-f]{6}$');