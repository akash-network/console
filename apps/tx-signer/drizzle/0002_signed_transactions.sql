CREATE TABLE "signed_transactions" (
	"tx_hash" text PRIMARY KEY NOT NULL,
	"signer_address" text NOT NULL,
	"signed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "idx_signed_transactions_signed_at" ON "signed_transactions" USING btree ("signed_at");