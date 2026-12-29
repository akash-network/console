import type { operationDefs } from "@akashnetwork/console-api-types";

export type CloudflareConnection = operationDefs["updateCloudflareConnection"]["responses"][200]["content"]["application/json"]["data"];
