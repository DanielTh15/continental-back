ALTER TABLE "pos"."tenants" ADD COLUMN "logo_key" text;--> statement-breakpoint
ALTER TABLE "pos"."tenants" ADD COLUMN "cover_key" text;--> statement-breakpoint
ALTER TABLE "pos"."products" ADD COLUMN "photo_key" text;--> statement-breakpoint
ALTER TABLE "pos"."tenants" ADD CONSTRAINT "tenants_image_keys" CHECK (("logo_key" is null or "logo_key" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') and ("cover_key" is null or "cover_key" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'));--> statement-breakpoint
ALTER TABLE "pos"."products" ADD CONSTRAINT "products_photo_key" CHECK ("photo_key" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');