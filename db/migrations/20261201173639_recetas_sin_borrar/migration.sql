ALTER TABLE "pos"."recipe_items" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
-- Escrito a mano: nada se borra (la receta marca lo quitado).
revoke delete on pos.recipe_items from pos_app;
