CREATE TABLE "akash"."lease_memo_deployments" (
	"memo" text NOT NULL,
	"deployment_id" bigint NOT NULL,
	"last_lease_height" bigint NOT NULL,
	CONSTRAINT "lease_memo_deployments_memo_deployment_id_pk" PRIMARY KEY("memo","deployment_id")
);
