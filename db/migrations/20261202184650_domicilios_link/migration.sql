ALTER TABLE "pos"."tenant_settings" ADD COLUMN "delivery_web_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."tenant_settings" ADD COLUMN "delivery_whatsapp" text;--> statement-breakpoint
ALTER TABLE "pos"."tenant_settings" ADD COLUMN "delivery_min_order_cop" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."tenant_settings" ADD COLUMN "delivery_zones" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."qr_requests" ADD COLUMN "kind" text DEFAULT 'MESA' NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."qr_requests" ADD COLUMN "delivery" jsonb;--> statement-breakpoint
ALTER TABLE "pos"."qr_requests" ADD COLUMN "delivery_fee_cop" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."tenant_settings" ADD CONSTRAINT "settings_delivery_web" CHECK ("delivery_min_order_cop" between 0 and 2000000 and ("delivery_whatsapp" is null or "delivery_whatsapp" ~ '^[0-9]{10,15}$'));--> statement-breakpoint
ALTER TABLE "pos"."qr_requests" ADD CONSTRAINT "qr_requests_kind" CHECK ("kind" in ('MESA', 'DOMICILIO') and ("kind" = 'DOMICILIO') = ("delivery" is not null) and "delivery_fee_cop" >= 0);