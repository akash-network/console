ALTER TABLE "cosmos"."transactions" ADD COLUMN "fee_payer" text;--> statement-breakpoint
ALTER TABLE "cosmos"."transactions" ADD COLUMN "fee_granter" text;--> statement-breakpoint
ALTER TABLE "cosmos"."transactions" ADD COLUMN "memo" text;--> statement-breakpoint
ALTER TABLE "cosmos"."transactions" ADD COLUMN "timeout_height" numeric(20, 0);--> statement-breakpoint
ALTER TABLE "cosmos"."transactions" ADD COLUMN "signers" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "cosmos"."transactions" ADD COLUMN "codespace" text;--> statement-breakpoint
ALTER TABLE "cosmos"."transactions" ADD COLUMN "error_log" text;