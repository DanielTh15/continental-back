ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "preset" SET DEFAULT 'indigo';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "default_mode" SET DEFAULT 'system';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "carta_fondo" SET DEFAULT 'clara';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "carta_color" SET DEFAULT 'tomate';--> statement-breakpoint
ALTER TABLE "pos"."dining_tables" ALTER COLUMN "qr_token" SET DEFAULT replace(gen_random_uuid()::text, '-', '');--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" DROP CONSTRAINT "tenant_themes_preset", ADD CONSTRAINT "tenant_themes_preset" CHECK (preset in ('indigo', 'brasa', 'bosque', 'oceano', 'grafito', 'alto-contraste', 'continental'));--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" DROP CONSTRAINT "tenant_themes_carta_fondo", ADD CONSTRAINT "tenant_themes_carta_fondo" CHECK (carta_fondo in ('clara', 'gris', 'vainilla', 'oscura', 'negra'));--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" DROP CONSTRAINT "tenant_themes_carta_color", ADD CONSTRAINT "tenant_themes_carta_color" CHECK (carta_color in ('tomate', 'naranja', 'verde', 'azul', 'dorado') or carta_color ~ '^#[0-9a-f]{6}$');--> statement-breakpoint
-- Escrito a mano: los códigos de QR que ya existían se generaron con md5(random()), que no es
-- aleatoriedad criptográfica. Se cambian todos (la función es nueva y no hay QR impresos en uso).
UPDATE "pos"."dining_tables" SET "qr_token" = replace(gen_random_uuid()::text, '-', '');
