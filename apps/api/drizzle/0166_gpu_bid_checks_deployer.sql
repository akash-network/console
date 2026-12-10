SET lock_timeout = '3s';--> statement-breakpoint
ALTER TABLE "gpu_bid_checks" ADD COLUMN "deployer" varchar(255);--> statement-breakpoint
RESET lock_timeout;
