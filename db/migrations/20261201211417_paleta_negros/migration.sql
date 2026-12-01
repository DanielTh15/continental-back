ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "default_mode" SET DEFAULT 'dark';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "carta_fondo" SET DEFAULT 'carbon';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "carta_color" SET DEFAULT 'naranja';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" DROP CONSTRAINT "tenant_themes_carta_fondo", ADD CONSTRAINT "tenant_themes_carta_fondo" CHECK (carta_fondo in ('negra', 'clara', 'gris', 'vainilla', 'oscura', 'arena', 'carbon'));--> statement-breakpoint
-- Versión en negros (pedido del usuario): quien seguía con el defecto anterior (Continental claro;
-- carta Arena + Coral) pasa al nuevo: Continental oscuro y carta Carbón + Naranja.
UPDATE "pos"."tenant_themes" SET "default_mode" = 'dark' WHERE "preset" = 'continental' AND "default_mode" = 'light';--> statement-breakpoint
UPDATE "pos"."tenant_themes" SET "carta_fondo" = 'carbon', "carta_color" = 'naranja' WHERE "carta_fondo" = 'arena' AND "carta_color" = 'coral';
