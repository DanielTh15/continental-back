ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "preset" SET DEFAULT 'continental';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "default_mode" SET DEFAULT 'dark';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "carta_fondo" SET DEFAULT 'negra';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "carta_color" SET DEFAULT 'dorado';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" DROP CONSTRAINT "tenant_themes_preset", ADD CONSTRAINT "tenant_themes_preset" CHECK (preset in ('continental', 'indigo', 'brasa', 'bosque', 'oceano', 'grafito', 'alto-contraste'));--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" DROP CONSTRAINT "tenant_themes_carta_fondo", ADD CONSTRAINT "tenant_themes_carta_fondo" CHECK (carta_fondo in ('negra', 'clara', 'gris', 'vainilla', 'oscura'));--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" DROP CONSTRAINT "tenant_themes_carta_color", ADD CONSTRAINT "tenant_themes_carta_color" CHECK (carta_color in ('dorado', 'tomate', 'naranja', 'verde', 'azul') or carta_color ~ '^#[0-9a-f]{6}$');--> statement-breakpoint
-- Escrito a mano: los restaurantes que seguían con la apariencia de fábrica pasan a la de Continental
-- (negro y dorado). Los que ya eligieron otra la conservan.
UPDATE "pos"."tenant_themes" SET "preset" = 'continental', "default_mode" = 'dark' WHERE "preset" = 'indigo' AND "default_mode" = 'system';--> statement-breakpoint
UPDATE "pos"."tenant_themes" SET "carta_fondo" = 'negra', "carta_color" = 'dorado' WHERE "carta_fondo" = 'clara' AND "carta_color" = 'tomate';
