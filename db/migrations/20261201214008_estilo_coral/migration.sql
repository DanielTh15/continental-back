ALTER TABLE "pos"."tenant_themes" ALTER COLUMN "carta_color" SET DEFAULT 'coral';--> statement-breakpoint
-- Estilo de la referencia del usuario (negro ciruela con rojo coral): quien seguía con la carta por
-- defecto anterior (Carbón + Naranja) pasa a Carbón + Coral.
UPDATE "pos"."tenant_themes" SET "carta_color" = 'coral' WHERE "carta_fondo" = 'carbon' AND "carta_color" = 'naranja';
