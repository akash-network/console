CREATE TABLE "akash"."network_block_totals" (
	"height" bigint PRIMARY KEY NOT NULL,
	"datetime" timestamp with time zone NOT NULL,
	"active_lease_count" integer NOT NULL,
	"total_lease_count" bigint NOT NULL,
	"total_tx_count" bigint NOT NULL,
	"active_cpu_units" bigint NOT NULL,
	"active_gpu_units" bigint NOT NULL,
	"active_memory_bytes" bigint NOT NULL,
	"active_ephemeral_storage_bytes" bigint NOT NULL,
	"active_persistent_storage_bytes" bigint NOT NULL,
	"total_uakt_spent" numeric(38, 18) NOT NULL,
	"total_uusdc_spent" numeric(38, 18) NOT NULL,
	"total_uact_spent" numeric(38, 18) NOT NULL
);
