CREATE TABLE "provider_daily_stats" (
	"date" date NOT NULL,
	"owner" text NOT NULL,
	"host_uri" text NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"active_cpu" bigint DEFAULT 0 NOT NULL,
	"active_gpu" bigint DEFAULT 0 NOT NULL,
	"active_memory" bigint DEFAULT 0 NOT NULL,
	"active_ephemeral_storage" bigint DEFAULT 0 NOT NULL,
	"active_persistent_storage" bigint DEFAULT 0 NOT NULL,
	"pending_cpu" bigint DEFAULT 0 NOT NULL,
	"pending_gpu" bigint DEFAULT 0 NOT NULL,
	"pending_memory" bigint DEFAULT 0 NOT NULL,
	"pending_ephemeral_storage" bigint DEFAULT 0 NOT NULL,
	"pending_persistent_storage" bigint DEFAULT 0 NOT NULL,
	"available_cpu" bigint DEFAULT 0 NOT NULL,
	"available_gpu" bigint DEFAULT 0 NOT NULL,
	"available_memory" bigint DEFAULT 0 NOT NULL,
	"available_ephemeral_storage" bigint DEFAULT 0 NOT NULL,
	"available_persistent_storage" bigint DEFAULT 0 NOT NULL,
	"lease_count" integer DEFAULT 0 NOT NULL,
	"deployment_count" integer DEFAULT 0 NOT NULL,
	"node_count" integer DEFAULT 0 NOT NULL,
	"gpu_node_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "provider_daily_stats_date_owner_pk" PRIMARY KEY("date","owner")
);
--> statement-breakpoint
CREATE TABLE "provider_gpu_daily_stats" (
	"date" date NOT NULL,
	"owner" text NOT NULL,
	"vendor" text NOT NULL,
	"model" text NOT NULL,
	"node_count" integer DEFAULT 0 NOT NULL,
	"total_gpus" integer DEFAULT 0 NOT NULL,
	"leased_gpus" double precision DEFAULT 0 NOT NULL,
	CONSTRAINT "provider_gpu_daily_stats_date_owner_vendor_model_pk" PRIMARY KEY("date","owner","vendor","model")
);
