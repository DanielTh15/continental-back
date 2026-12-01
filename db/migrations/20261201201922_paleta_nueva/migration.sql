ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "default_mode" SET DEFAULT 'light';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "carta_fondo" SET DEFAULT 'arena';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "carta_color" SET DEFAULT 'coral';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" DROP CONSTRAINT "tenant_themes_preset", ADD CONSTRAINT "tenant_themes_preset" CHECK (preset in ('continental', 'indigo', 'brasa', 'bosque', 'oceano', 'grafito', 'alto-contraste', 'noche'));--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" DROP CONSTRAINT "tenant_themes_carta_fondo", ADD CONSTRAINT "tenant_themes_carta_fondo" CHECK (carta_fondo in ('negra', 'clara', 'gris', 'vainilla', 'oscura', 'arena'));--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" DROP CONSTRAINT "tenant_themes_carta_color", ADD CONSTRAINT "tenant_themes_carta_color" CHECK (carta_color in ('dorado', 'tomate', 'naranja', 'verde', 'azul', 'coral') or carta_color ~ '^#[0-9a-f]{6}$');--> statement-breakpoint
-- Nueva paleta (rojo, naranja, amarillo, menta, azul, lavanda): los restaurantes que seguían con el
-- tema anterior por defecto (Continental oscuro; carta negra con dorado) pasan al nuevo. El negro con
-- dorado queda como el tema "Noche" y la carta "Negra" + "Dorado", para quien lo quiera.
UPDATE "pos"."tenant_themes" SET "default_mode" = 'light' WHERE "preset" = 'continental' AND "default_mode" = 'dark';--> statement-breakpoint
UPDATE "pos"."tenant_themes" SET "carta_fondo" = 'arena', "carta_color" = 'coral' WHERE "carta_fondo" = 'negra' AND "carta_color" = 'dorado';
