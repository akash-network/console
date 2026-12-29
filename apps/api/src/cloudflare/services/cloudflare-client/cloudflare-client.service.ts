import createError from "http-errors";
import { inject, singleton } from "tsyringe";
import { z } from "zod";

import type { CloudflareZone } from "@src/cloudflare/model-schemas";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";

const API_URL = "https://api.cloudflare.com/client/v4";
const REQUEST_TIMEOUT_MS = 10_000;
/** Cloudflare's own page limit, so one page shows whether a token reaches more. */
const MAX_ZONES = 50;

export const CLOUDFLARE_TOKEN_REFUSED_ERROR_CODE = "cloudflare_token_refused";
export const CLOUDFLARE_TOKEN_TOO_BROAD_ERROR_CODE = "cloudflare_token_too_broad";
export const CLOUDFLARE_UNAVAILABLE_ERROR_CODE = "cloudflare_unavailable";

/** Ids end up in request paths, so anything but Cloudflare's own format is refused. */
const CloudflareIdSchema = z.string().regex(/^[0-9a-f]{32}$/);
const TokenSchema = z.object({ result: z.object({ status: z.string(), expires_on: z.string().datetime({ offset: true }).nullish() }) });
const ZonesSchema = z.object({
  result: z.array(z.object({ id: CloudflareIdSchema, name: z.string().min(1) })),
  result_info: z.object({ total_count: z.number() })
});

type CloudflareRequest = { operation: string; path: string; token: string };

/** Every call Console makes to Cloudflare. A token leaves this class only in the Authorization header, and no Cloudflare answer or fetch error is passed on. */
@singleton()
export class CloudflareClientService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(@inject(LOGGER_FACTORY) createLogger: CreateLogger) {
    this.#logger = createLogger({ context: CloudflareClientService.name });
  }

  async verifyToken(token: string): Promise<{ expiresAt: Date | null }> {
    const { result } = await this.#read({ operation: "verify_token", path: "/user/tokens/verify", token }, TokenSchema);

    if (result.status !== "active") throw tokenRefusedError();

    return { expiresAt: result.expires_on ? new Date(result.expires_on) : null };
  }

  async listZones(token: string): Promise<CloudflareZone[]> {
    const { result, result_info: info } = await this.#read({ operation: "list_zones", path: `/zones?status=active&per_page=${MAX_ZONES}`, token }, ZonesSchema);

    if (info.total_count > MAX_ZONES) {
      throw createError(422, `This token reaches more than ${MAX_ZONES} domains. Limit it to the domains your deployments use.`, {
        errorCode: CLOUDFLARE_TOKEN_TOO_BROAD_ERROR_CODE
      });
    }

    return result.map(({ id, name }) => ({ id, name: name.toLowerCase() }));
  }

  async canReadDnsRecords(token: string, zoneId: string): Promise<boolean> {
    const response = await this.#request({ operation: "read_dns_records", path: `/zones/${CloudflareIdSchema.parse(zoneId)}/dns_records?per_page=1`, token });
    await response.body?.cancel();

    return response.ok;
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
      headers: { Accept: "application/json", Authorization: `Bearer ${request.token}` },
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
