SET lock_timeout = '3s';--> statement-breakpoint
ALTER TABLE "userSetting" ADD COLUMN "last_browser_id" uuid;--> statement-breakpoint
ALTER TABLE "deleted_trial_accounts" ADD COLUMN "browser_id_hash" varchar(64);--> statement-breakpoint
CREATE INDEX "deleted_trial_accounts_browser_id_hash_idx" ON "deleted_trial_accounts" USING btree ("browser_id_hash");--> statement-breakpoint
RESET lock_timeout;