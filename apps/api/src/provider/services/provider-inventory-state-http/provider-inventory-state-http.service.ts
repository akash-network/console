import { z } from "@hono/zod-openapi";
import chunk from "lodash/chunk";
import { inject, singleton } from "tsyringe";

import { PROVIDER_CONFIG, type ProviderConfig } from "@src/provider/providers/config.provider";

const ResourceUsageSchema = z.object({
  active: z.number(),
  pending: z.number(),
  available: z.number()
});

const ProviderStateSchema = z.object({
  owner: z.string(),
  hostUri: z.string(),
  isOnline: z.boolean(),
  lastSeenAt: z.string().nullable(),
  akashVersion: z.string().nullable(),
  cosmosSdkVersion: z.string().nullable(),
  ipRegion: z.string().nullable(),
  ipRegionCode: z.string().nullable(),
  ipCountry: z.string().nullable(),
  ipCountryCode: z.string().nullable(),
  ipLat: z.number().nullable(),
  ipLon: z.number().nullable(),
  leaseCount: z.number().int().nullable(),
  deploymentCount: z.number().int().nullable(),
  stats: z.object({
    cpu: ResourceUsageSchema,
    gpu: ResourceUsageSchema,
    memory: ResourceUsageSchema,
    ephemeralStorage: ResourceUsageSchema,
    persistentStorage: ResourceUsageSchema
  }),
  nodes: z.array(
    z.object({
      gpus: z.array(z.object({ vendor: z.string(), name: z.string(), interface: z.string(), memorySize: z.string() })),
      cpus: z.array(z.object({ vendor: z.string(), model: z.string(), vcores: z.number().int().nullable(), arch: z.string().nullable() }))
    })
  )
});

const ProviderStatesResponseSchema = z.object({ data: z.array(ProviderStateSchema) });

const ProviderUptimeSchema = z.object({
  owner: z.string(),
  uptime1d: z.number().nullable(),
  uptime7d: z.number().nullable(),
  uptime30d: z.number().nullable()
});

const ProviderUptimesResponseSchema = z.object({ providers: z.array(ProviderUptimeSchema) });

const ProviderUptimeDetailSchema = ProviderUptimeSchema.extend({
  timeline: z.array(z.object({ checkDate: z.string(), isOnline: z.boolean() }))
});

export type ProviderState = z.infer<typeof ProviderStateSchema>;
export type ProviderUptime = z.infer<typeof ProviderUptimeSchema>;
export type ProviderUptimeDetail = z.infer<typeof ProviderUptimeDetailSchema>;

/** Provider inventory refuses a request listing more owners than this. */
export const MAX_OWNERS_PER_REQUEST = 200;

@singleton()
export class ProviderInventoryStateHttpService {
  readonly #config: ProviderConfig;

  constructor(@inject(PROVIDER_CONFIG) config: ProviderConfig) {
    this.#config = config;
  }

  /** Every tracked provider when no owners are given. */
  async findProviderStates(owners?: string[]): Promise<ProviderState[]> {
    if (!owners) {
      return ProviderStatesResponseSchema.parse(await this.#get("/v1/providers")).data;
    }

    const pages = await Promise.all(
      chunk(owners, MAX_OWNERS_PER_REQUEST).map(async ownersOfPage => {
        const body = await this.#get("/v1/providers", { owners: ownersOfPage.join(",") });
        return ProviderStatesResponseSchema.parse(body).data;
      })
    );

    return pages.flat();
  }

  async findProviderState(owner: string): Promise<ProviderState | null> {
    const body = await this.#find(`/v1/providers/${encodeURIComponent(owner)}/inventory`);

    return body === null ? null : ProviderStateSchema.parse(body);
  }

  async findProviderUptimes(): Promise<ProviderUptime[]> {
    return ProviderUptimesResponseSchema.parse(await this.#get("/v1/provider-uptime")).providers;
  }

  async findProviderUptime(owner: string): Promise<ProviderUptimeDetail | null> {
    const body = await this.#find(`/v1/providers/${encodeURIComponent(owner)}/uptime`);

    return body === null ? null : ProviderUptimeDetailSchema.parse(body);
  }

  async #find(path: string): Promise<unknown> {
    const response = await this.#fetch(path, {});

    return response.status === 404 ? null : await readJson(response, path);
  }

  async #get(path: string, params: Record<string, string> = {}): Promise<unknown> {
    return await readJson(await this.#fetch(path, params), path);
  }

  async #fetch(path: string, params: Record<string, string>): Promise<Response> {
    const url = new URL(path, this.#config.PROVIDER_INVENTORY_API_URL);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }

    return await fetch(url, { signal: AbortSignal.timeout(this.#config.PROVIDER_INVENTORY_REQUEST_TIMEOUT_MS) });
  }
}

async function readJson(response: Response, path: string): Promise<unknown> {
  if (!response.ok) {
    throw new Error(`Provider inventory returned ${response.status} for ${path}`);
  }

  return await response.json();
}
