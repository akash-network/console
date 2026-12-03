SET lock_timeout = '3s';--> statement-breakpoint
ALTER TABLE "template" ALTER COLUMN "id" SET DEFAULT uuid_generate_v4();--> statement-breakpoint
ALTER TABLE "templateFavorite" ALTER COLUMN "id" SET DEFAULT uuid_generate_v4();--> statement-breakpoint
RESET lock_timeout;
