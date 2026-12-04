CREATE TABLE "signed_transaction_audit_cursors" (
	"network" varchar(32) PRIMARY KEY NOT NULL,
	"height" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
