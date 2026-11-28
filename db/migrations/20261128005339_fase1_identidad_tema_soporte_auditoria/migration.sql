CREATE SCHEMA "pos_auth";
--> statement-breakpoint
CREATE TABLE "pos"."audit_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pos"."audit_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"tenant_id" uuid,
	"actor_id" uuid,
	"actor_role" text,
	"on_behalf_of" uuid,
	"action" text NOT NULL,
	"entity" text NOT NULL,
	"entity_id" text,
	"before" jsonb,
	"after" jsonb,
	"reason" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_events_action" CHECK ("action" ~ '^[A-Z][A-Z_]{2,59}$')
);
--> statement-breakpoint
CREATE TABLE "pos"."support_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "support_sessions_reason_len" CHECK (char_length(btrim("reason")) between 5 and 200),
	CONSTRAINT "support_sessions_window" CHECK ("expires_at" > "started_at")
);
--> statement-breakpoint
CREATE TABLE "pos"."tenant_themes" (
	"tenant_id" uuid PRIMARY KEY,
	"preset" text DEFAULT 'indigo' NOT NULL,
	"default_mode" text DEFAULT 'system' NOT NULL,
	"tokens" jsonb,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_themes_preset" CHECK (preset in ('indigo', 'brasa', 'bosque', 'oceano', 'grafito', 'alto-contraste')),
	CONSTRAINT "tenant_themes_mode" CHECK (default_mode in ('light', 'dark', 'system'))
);
--> statement-breakpoint
CREATE TABLE "pos_auth"."refresh_tokens" (
	"id" text PRIMARY KEY,
	"family_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"family_expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"claims" jsonb
);
--> statement-breakpoint
CREATE TABLE "pos_auth"."revoked_refresh_families" (
	"family_id" text PRIMARY KEY,
	"revoked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pos"."users" ADD COLUMN "pin_failed_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos"."users" ADD COLUMN "pin_locked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pos"."users" ADD COLUMN "last_login_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "audit_events_tenant_at_idx" ON "pos"."audit_events" ("tenant_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "support_sessions_open_idx" ON "pos"."support_sessions" ("user_id") WHERE "ended_at" is null;--> statement-breakpoint
CREATE INDEX "refresh_tokens_family_idx" ON "pos_auth"."refresh_tokens" ("family_id");--> statement-breakpoint
CREATE INDEX "refresh_tokens_user_idx" ON "pos_auth"."refresh_tokens" ("user_id");--> statement-breakpoint
ALTER TABLE "pos"."audit_events" ADD CONSTRAINT "audit_events_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."audit_events" ADD CONSTRAINT "audit_events_actor_id_users_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."audit_events" ADD CONSTRAINT "audit_events_on_behalf_of_users_id_fkey" FOREIGN KEY ("on_behalf_of") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."support_sessions" ADD CONSTRAINT "support_sessions_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "pos"."users"("id");--> statement-breakpoint
ALTER TABLE "pos"."support_sessions" ADD CONSTRAINT "support_sessions_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ADD CONSTRAINT "tenant_themes_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "pos"."tenants"("id");--> statement-breakpoint
ALTER TABLE "pos"."tenant_themes" ADD CONSTRAINT "tenant_themes_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "pos"."users"("id");