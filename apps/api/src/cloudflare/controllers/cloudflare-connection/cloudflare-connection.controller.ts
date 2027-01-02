import assert from "http-assert";
import { singleton } from "tsyringe";

import { Protected } from "@src/auth/services/auth.service";
import type {
  ChooseCloudflareDomainsRequest,
  CloudflareAuthorizationResponse,
  CloudflareConnectionResponse,
  CloudflareDomainsResponse,
  CompleteCloudflareAuthorizationRequest,
  ConnectCloudflareRequest,
  FindCloudflareConnectionResponse
} from "@src/cloudflare/http-schemas/cloudflare-connection.schema";
import type { CloudflareConnectionOutput } from "@src/cloudflare/repositories/cloudflare-connection/cloudflare-connection.repository";
import { CloudflareAuthorizationService } from "@src/cloudflare/services/cloudflare-authorization/cloudflare-authorization.service";
import { CloudflareConnectionService } from "@src/cloudflare/services/cloudflare-connection/cloudflare-connection.service";
import { CloudflareDomainsService } from "@src/cloudflare/services/cloudflare-domains/cloudflare-domains.service";
import type { AuthMethod } from "@src/core/types/app-context";

type RequestOrigin = { authMethod?: AuthMethod };

/** A leaked API key must not be able to swap the token that edits an organization's DNS, so every action needs a signed-in session. */
@singleton()
export class CloudflareConnectionController {
  constructor(
    private readonly cloudflareConnectionService: CloudflareConnectionService,
    private readonly cloudflareAuthorizationService: CloudflareAuthorizationService,
    private readonly cloudflareDomainsService: CloudflareDomainsService
  ) {}

  @Protected([{ action: "read", subject: "CloudflareConnection" }])
  async find(origin: RequestOrigin): Promise<FindCloudflareConnectionResponse> {
    assertSession(origin);
    const connection = await this.cloudflareConnectionService.find();

    return { data: connection ? toConnectionResponse(connection) : null, meta: { canAuthorize: this.cloudflareAuthorizationService.isAvailable } };
  }

  @Protected([{ action: "create", subject: "CloudflareConnection" }])
  async connect({ token }: ConnectCloudflareRequest["data"], origin: RequestOrigin): Promise<CloudflareConnectionResponse> {
    assertSession(origin);

    return { data: toConnectionResponse(await this.cloudflareConnectionService.connect(token)) };
  }

  @Protected([{ action: "create", subject: "CloudflareConnection" }])
  async startAuthorization(origin: RequestOrigin): Promise<CloudflareAuthorizationResponse> {
    assertSession(origin);

    return { data: { url: await this.cloudflareAuthorizationService.start() } };
  }

  @Protected([{ action: "create", subject: "CloudflareConnection" }])
  async completeAuthorization(authorization: CompleteCloudflareAuthorizationRequest["data"], origin: RequestOrigin): Promise<CloudflareConnectionResponse> {
    assertSession(origin);

    return { data: toConnectionResponse(await this.cloudflareAuthorizationService.complete(authorization)) };
  }

  @Protected([{ action: "read", subject: "CloudflareConnection" }])
  async listDomains(origin: RequestOrigin): Promise<CloudflareDomainsResponse> {
    assertSession(origin);

    return { data: { domains: await this.cloudflareDomainsService.list() } };
  }

  @Protected([{ action: "update", subject: "CloudflareConnection" }])
  async chooseDomains({ domains }: ChooseCloudflareDomainsRequest["data"], origin: RequestOrigin): Promise<CloudflareConnectionResponse> {
    assertSession(origin);

    return { data: toConnectionResponse(await this.cloudflareDomainsService.choose(domains)) };
  }

  @Protected([{ action: "delete", subject: "CloudflareConnection" }])
  async disconnect(origin: RequestOrigin): Promise<void> {
    assertSession(origin);

    await this.cloudflareConnectionService.disconnect();
  }
}

function assertSession({ authMethod }: RequestOrigin) {
  assert(authMethod === "bearer", 403, "Cloudflare can only be managed from a signed-in Console session.", { errorCode: "session_required" });
}

function toConnectionResponse(connection: CloudflareConnectionOutput): CloudflareConnectionResponse["data"] {
  const { zones, createdAt, tokenExpiresAt, sealedRefreshToken, refusedAt } = connection;

  return {
    method: sealedRefreshToken ? "authorization" : "api_token",
    needsReconnecting: !!refusedAt,
    domains: zones.map(({ name }) => name).sort(),
    connectedAt: createdAt.toISOString(),
    tokenExpiresAt: tokenExpiresAt?.toISOString() ?? null
  };
}
