ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "carta_color" SET DEFAULT 'naranja';--> statement-breakpoint
-- El usuario pidió volver a la apariencia anterior: la carta por defecto vuelve a Carbón + Naranja.
UPDATE "pos"."tenant_themes" SET "carta_color" = 'naranja' WHERE "carta_fondo" = 'carbon' AND "carta_color" = 'coral';
