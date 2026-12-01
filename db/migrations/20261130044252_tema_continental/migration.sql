ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "preset" SET DEFAULT 'continental';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "default_mode" SET DEFAULT 'dark';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "carta_fondo" SET DEFAULT 'negra';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "carta_color" SET DEFAULT 'dorado';--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" DROP CONSTRAINT "tenant_themes_preset", ADD CONSTRAINT "tenant_themes_preset" CHECK (preset in ('continental', 'indigo', 'brasa', 'bosque', 'oceano', 'grafito', 'alto-contraste'));--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" DROP CONSTRAINT "tenant_themes_carta_fondo", ADD CONSTRAINT "tenant_themes_carta_fondo" CHECK (carta_fondo in ('negra', 'clara', 'gris', 'vainilla', 'oscura'));--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" DROP CONSTRAINT "tenant_themes_carta_color", ADD CONSTRAINT "tenant_themes_carta_color" CHECK (carta_color in ('dorado', 'tomate', 'naranja', 'verde', 'azul') or carta_color ~ '^#[0-9a-f]{6}$');--> statement-breakpoint
-- Continental (negro y dorado) es una opción más de Apariencia: esta migración NO cambia la
-- apariencia de ningún restaurante existente (decisión del 2026-11-30). Los valores por defecto
-- vuelven a los de fábrica en 20261201034341_apariencia_de_fabrica_y_qr_seguro.
