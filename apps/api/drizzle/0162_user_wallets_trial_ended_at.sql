SET lock_timeout = '3s';--> statement-breakpoint
ALTER TABLE "user_wallets" ADD COLUMN "trial_ended_at" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;