SET lock_timeout = '3s';--> statement-breakpoint
ALTER TABLE "apps" ADD COLUMN "registry_credential_id" uuid;--> statement-breakpoint
RESET lock_timeout;
