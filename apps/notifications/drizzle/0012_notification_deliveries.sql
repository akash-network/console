CREATE TABLE "notification_deliveries" (
	"notification_channel_id" uuid NOT NULL,
	"notification_id" text NOT NULL,
	"claimed_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "notification_deliveries_pk" PRIMARY KEY("notification_channel_id","notification_id")
);
--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_notification_channel_id_fk" FOREIGN KEY ("notification_channel_id") REFERENCES "public"."notification_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_notification_deliveries_claimed_at" ON "notification_deliveries" USING btree ("claimed_at");