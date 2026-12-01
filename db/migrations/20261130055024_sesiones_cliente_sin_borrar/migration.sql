ALTER TABLE "pos"."customer_sessions" ADD COLUMN "revoked_at" timestamp with time zone;--> statement-breakpoint
-- La API nunca borra: salir cierra la sesión con revoked_at.
revoke delete on pos.customer_sessions from pos_app;
