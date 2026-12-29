CREATE TABLE "deployment_failovers" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"wallet_id" integer NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid,
	"owner" varchar(255) NOT NULL,
	"dseq" varchar(255) NOT NULL,
	"gseq" integer NOT NULL,
	"reason" varchar(32) NOT NULL,
	"status" varchar(16) DEFAULT 'moving' NOT NULL,
	"outcome" varchar(32),
	"from_provider" varchar(255) NOT NULL,
	"from_oseq" integer NOT NULL,
	"from_price" jsonb NOT NULL,
	"to_provider" varchar(255),
	"to_oseq" integer,
	"to_price" jsonb,
	"chosen_at" timestamp with time zone,
	"bids_requested_at" timestamp with time zone,
	"excluded_providers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "deployment_failovers" ADD CONSTRAINT "deployment_failovers_wallet_id_user_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."user_wallets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_failovers" ADD CONSTRAINT "deployment_failovers_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_failovers" ADD CONSTRAINT "deployment_failovers_user_id_userSetting_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."userSetting"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "deployment_failovers_moving_owner_dseq_gseq_idx" ON "deployment_failovers" USING btree ("owner","dseq","gseq") WHERE "deployment_failovers"."status" = 'moving';--> statement-breakpoint
CREATE INDEX "deployment_failovers_owner_dseq_created_at_idx" ON "deployment_failovers" USING btree ("owner","dseq","created_at" DESC NULLS LAST);