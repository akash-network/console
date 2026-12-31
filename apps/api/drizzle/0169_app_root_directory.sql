SET lock_timeout = '3s';--> statement-breakpoint
ALTER TABLE "apps" ADD COLUMN "root_directory" varchar(256);--> statement-breakpoint
RESET lock_timeout;