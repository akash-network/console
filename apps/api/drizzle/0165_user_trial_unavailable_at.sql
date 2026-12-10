SET lock_timeout = '3s';--> statement-breakpoint
ALTER TABLE "userSetting" ADD COLUMN "trial_unavailable_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;