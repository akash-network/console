import { PromisePool } from "@supercharge/promise-pool";

import type { CloudflareZone } from "@src/cloudflare/model-schemas";
import type { CloudflareClientService } from "@src/cloudflare/services/cloudflare-client/cloudflare-client.service";

const MAX_CONCURRENT_ZONE_CHECKS = 5;

export async function findZonesWithDnsAccess(
  client: Pick<CloudflareClientService, "canReadDnsRecords">,
  token: string,
  zones: CloudflareZone[]
): Promise<CloudflareZone[]> {
  const { results: hasDnsAccess } = await PromisePool.withConcurrency(MAX_CONCURRENT_ZONE_CHECKS)
    .for(zones)
    .useCorrespondingResults()
    .handleError(async error => {
      throw error;
    })
    .process(async ({ id }) => await client.canReadDnsRecords(token, id));

  return zones.filter((_, index) => hasDnsAccess[index] === true);
}
