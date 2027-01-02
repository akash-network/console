import createError from "http-errors";
import { inject, singleton } from "tsyringe";
import { z } from "zod";

import type { CloudflareZone } from "@src/cloudflare/model-schemas";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";

const API_URL = "https://api.cloudflare.com/client/v4";
const REQUEST_TIMEOUT_MS = 10_000;
/** Cloudflare's own page limit, so one page shows whether a token reaches more. */
const MAX_ZONES = 50;
/** An authorization covers whole accounts, so more domains are read than may be connected, up to what a person can pick from. */
const MAX_LISTED_PAGES = 10;
/** Tokens an account owns rather than one of its users, which only that account can verify. */
const ACCOUNT_TOKEN_PREFIX = "cfat_";

export const CLOUDFLARE_TOKEN_REFUSED_ERROR_CODE = "cloudflare_token_refused";
export const CLOUDFLARE_TOKEN_TOO_BROAD_ERROR_CODE = "cloudflare_token_too_broad";
export const CLOUDFLARE_TOO_MANY_DOMAINS_ERROR_CODE = "cloudflare_too_many_domains";
export const CLOUDFLARE_UNAVAILABLE_ERROR_CODE = "cloudflare_unavailable";

/** Ids end up in request paths, so anything but Cloudflare's own format is refused. */
const CloudflareIdSchema = z.string().regex(/^[0-9a-f]{32}$/);
const TokenSchema = z.object({ result: z.object({ status: z.string(), expires_on: z.string().datetime({ offset: true }).nullish() }) });
const ZonesSchema = z.object({
  result: z.array(z.object({ id: CloudflareIdSchema, name: z.string().min(1), account: z.object({ id: CloudflareIdSchema }) })),
  result_info: z.object({ total_count: z.number() })
});

const CnameRecordSchema = z.object({
  id: CloudflareIdSchema,
  type: z.literal("CNAME"),
  name: z.string(),
  content: z.string(),
  ttl: z.number(),
  proxied: z.boolean()
});
const CnameRecordsSchema = z.object({ result: z.array(CnameRecordSchema) });
const UpdatedRecordSchema = z.object({ result: CnameRecordSchema });

export type CnameRecord = z.infer<typeof CnameRecordSchema>;
export type CloudflareAccess = { zones: CloudflareZone[]; expiresAt: Date | null };

type CloudflareRequest = { operation: string; path: string; token: string; method?: "PATCH"; body?: object };

/** Every call Console makes to Cloudflare. A token leaves this class only in the Authorization header, and no Cloudflare answer or fetch error is passed on. */
@singleton()
export class CloudflareClientService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(@inject(LOGGER_FACTORY) createLogger: CreateLogger) {
    this.#logger = createLogger({ context: CloudflareClientService.name });
  }

  /** The zones are read first because an account's token is verified under the account that holds them. */
  async readAccess(token: string): Promise<CloudflareAccess> {
    const { zones, accountId } = await this.#listZones(token);
    if (token.startsWith(ACCOUNT_TOKEN_PREFIX) && !accountId) return { zones, expiresAt: null };

    const path = token.startsWith(ACCOUNT_TOKEN_PREFIX) ? `/accounts/${accountId}/tokens/verify` : "/user/tokens/verify";
    const { result } = await this.#read({ operation: "verify_token", path, token }, TokenSchema);

    if (result.status !== "active") throw tokenRefusedError();

    return { zones, expiresAt: result.expires_on ? new Date(result.expires_on) : null };
  }

  /** Every zone an authorization reaches, for its owner to choose from. */
  async listAllZones(token: string): Promise<CloudflareZone[]> {
    const { zones, total } = await this.#readZones(token, 1);

    if (total > MAX_ZONES * MAX_LISTED_PAGES) {
      throw createError(422, `This Cloudflare account has more than ${MAX_ZONES * MAX_LISTED_PAGES} domains. Connect with an API token instead.`, {
        errorCode: CLOUDFLARE_TOO_MANY_DOMAINS_ERROR_CODE
      });
    }

    for (let page = 2; page <= Math.ceil(total / MAX_ZONES); page++) {
      zones.push(...(await this.#readZones(token, page)).zones);
    }

    return zones;
  }

  async canReadDnsRecords(token: string, zoneId: string): Promise<boolean> {
    const response = await this.#request({ operation: "read_dns_records", path: `/zones/${CloudflareIdSchema.parse(zoneId)}/dns_records?per_page=1`, token });
    await response.body?.cancel();

    return response.ok;
  }

  /** The name is compared here too, so a record is never picked by how Cloudflare reads a filter. */
  async findCnameRecords(token: string, zoneId: string, name: string): Promise<CnameRecord[]> {
    const query = new URLSearchParams({ type: "CNAME", "name.exact": name });
    const path = `/zones/${CloudflareIdSchema.parse(zoneId)}/dns_records?${query}`;
    const { result } = await this.#read({ operation: "find_records", path, token }, CnameRecordsSchema);

    return result.filter(record => record.name.toLowerCase() === name);
  }

  /** Every field is sent as it was read, so only the target changes. */
  async pointCnameRecord(token: string, zoneId: string, { id, type, name, ttl, proxied }: CnameRecord, target: string): Promise<void> {
    const request: CloudflareRequest = {
      operation: "update_record",
      method: "PATCH",
      path: `/zones/${CloudflareIdSchema.parse(zoneId)}/dns_records/${CloudflareIdSchema.parse(id)}`,
      token,
      body: { type, name, content: target, ttl, proxied }
    };
    const { result } = await this.#read(request, UpdatedRecordSchema);

    if (result.id !== id || result.content.toLowerCase() !== target) throw this.#unavailable(request, { reason: "record_not_updated" });
  }

  async #listZones(token: string): Promise<{ zones: CloudflareZone[]; accountId: string | undefined }> {
    const { zones, total, accountId } = await this.#readZones(token, 1);

    if (total > MAX_ZONES) {
      throw createError(422, `This token reaches more than ${MAX_ZONES} domains. Limit it to the domains your deployments use.`, {
        errorCode: CLOUDFLARE_TOKEN_TOO_BROAD_ERROR_CODE
      });
    }

    return { zones, accountId };
  }

  async #readZones(token: string, page: number): Promise<{ zones: CloudflareZone[]; total: number; accountId: string | undefined }> {
    const path = `/zones?status=active&per_page=${MAX_ZONES}${page > 1 ? `&page=${page}` : ""}`;
    const { result, result_info: info } = await this.#read({ operation: "list_zones", path, token }, ZonesSchema);

    return { zones: result.map(({ id, name }) => ({ id, name: name.toLowerCase() })), total: info.total_count, accountId: result[0]?.account.id };
  }

  async #read<T extends z.ZodTypeAny>(request: CloudflareRequest, schema: T): Promise<z.output<T>> {
    const response = await this.#request(request);

    if (!response.ok) {
      await response.body?.cancel();
      throw tokenRefusedError();
    }

    const answer = schema.safeParse(await response.json().catch(() => undefined));

    if (!answer.success) throw this.#unavailable(request, { reason: "unexpected_answer", status: response.status });

    return answer.data;
  }

  /** Redirects are refused, so the token is only ever sent to Cloudflare's own API. */
  async #request(request: CloudflareRequest): Promise<Response> {
    const response = await fetch(`${API_URL}${request.path}`, {
      ...(request.method && { method: request.method, body: JSON.stringify(request.body) }),
      headers: { Accept: "application/json", Authorization: `Bearer ${request.token}`, ...(request.body && { "Content-Type": "application/json" }) },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    }).catch(() => {
      throw this.#unavailable(request, { reason: "unreachable" });
    });

    if (response.status === 429 || response.status >= 500) {
      await response.body?.cancel();
      throw this.#unavailable(request, { reason: "failed", status: response.status });
    }

    return response;
  }

  #unavailable({ operation }: CloudflareRequest, details: { reason: string; status?: number }) {
    this.#logger.warn({ event: "CLOUDFLARE_REQUEST_FAILED", operation, ...details });

    return createError(503, "Cloudflare didn't answer as expected. Try again in a few minutes.", { errorCode: CLOUDFLARE_UNAVAILABLE_ERROR_CODE });
  }
}

function tokenRefusedError() {
  return createError(422, "Cloudflare didn't accept this token. Create a new one with Zone Read and DNS Edit on your domains.", {
    errorCode: CLOUDFLARE_TOKEN_REFUSED_ERROR_CODE
  });
}
