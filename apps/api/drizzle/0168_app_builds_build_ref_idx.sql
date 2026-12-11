SET lock_timeout = '3s';--> statement-breakpoint
CREATE INDEX "app_builds_build_ref_idx" ON "app_builds" USING btree ("build_ref") WHERE "app_builds"."build_ref" IS NOT NULL;--> statement-breakpoint
RESET lock_timeout;
