import type { paths } from "@akashnetwork/console-api-types";

type CreateHardwareRequestData = paths["/v1/hardware-requests"]["post"]["requestBody"]["content"]["application/json"]["data"];
export type HardwareRequestConfiguration = NonNullable<CreateHardwareRequestData["configuration"]>;

export const MAX_REGION_LENGTH = 100;
