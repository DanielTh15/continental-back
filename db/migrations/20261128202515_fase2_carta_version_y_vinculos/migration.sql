ALTER TABLE "pos"."tenant_settings" ADD COLUMN "catalog_version" bigint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."product_modifier_groups" ADD COLUMN "is_active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "kitchen_stations_name_uq" ON "pos"."kitchen_stations" ("branch_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "modifier_groups_name_uq" ON "pos"."modifier_groups" ("tenant_id",lower("name"));