import createError from "http-errors";
import { createHash, timingSafeEqual } from "node:crypto";
import { inject, singleton } from "tsyringe";

import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { buildRegistryUsernameOf, matchesRegistrySecret, pullRegistryUsernameOf } from "@src/git-deployment/lib/registry-secret/registry-secret";
import { appRepositoryOf, grantRegistryAccess, type RegistryGrant } from "@src/git-deployment/lib/registry-token/registry-scope";
import { type GitDeploymentConfig, InjectGitDeploymentConfig } from "@src/git-deployment/providers/config.provider";
import { AppBuildRepository } from "@src/git-deployment/repositories/app-build/app-build.repository";
import { RegistryCredentialRepository } from "@src/git-deployment/repositories/registry-credential/registry-credential.repository";
import { RegistryTokenService } from "@src/git-deployment/services/registry-token/registry-token.service";

/** A build may still be pushing its image when its time limit runs out, and the build is failed only by the next check after it. */
export const BUILD_CREDENTIAL_GRACE_MS = 5 * 60 * 1000;
export const REGISTRY_REALM_CHALLENGE = 'Basic realm="Akash Console registry"';

const MINUTE_MS = 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SCOPED_USERNAME = /^(build|pull)_(.*)$/;
const BASIC_AUTHORIZATION = /^basic +(\S+)$/i;

/** The transitional shared credential, kept to today's access minus catalog and delete so the cutover breaks nothing, and removed in rollout step 10. */
const SHARED_CREDENTIAL_GRANTS: readonly RegistryGrant[] = [
  { repository: "apps/*", actions: ["pull", "push"] },
  { repository: "base/*", actions: ["pull", "push"] }
];

export type RegistryTokenResponse = { token: string; access_token: string; expires_in: number; issued_at: string };

type BasicCredentials = { username: string; password: string };
type Account = { subject: string; grants: readonly RegistryGrant[] };
type Refusal = { refused: string; kind: "build" | "pull" | "shared" | "unknown"; id?: string };

/** The realm of the registry Console runs: it swaps the Basic credentials in SDLs and build leases for a short-lived token scoped to one App. */
@singleton()
export class RegistryRealmService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    @InjectGitDeploymentConfig() private readonly config: GitDeploymentConfig,
    private readonly registryTokenService: RegistryTokenService,
    private readonly appBuildRepository: AppBuildRepository,
    private readonly registryCredentialRepository: RegistryCredentialRepository,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: RegistryRealmService.name });
  }

  /** Every exchange reads the database, so a credential stops working at the next exchange after its build ends or it is revoked. */
  async exchange({ authorization, scopes }: { authorization: string | undefined; scopes: readonly string[] }): Promise<RegistryTokenResponse> {
    if (!this.registryTokenService.isConfigured) {
      throw createError(503, "The image registry of this Console environment does not use token auth", { errorCode: "registry_token_auth_not_configured" });
    }

    const account = await this.#authenticate(parseBasicCredentials(authorization));

    if ("refused" in account) {
      this.#logger.warn({ event: "REGISTRY_TOKEN_REFUSED", reason: account.refused, kind: account.kind, id: account.id });
      throw createError(401, "Invalid registry credentials", { headers: { "WWW-Authenticate": REGISTRY_REALM_CHALLENGE } });
    }

    const { token, expiresIn, issuedAt } = await this.registryTokenService.sign({
      subject: account.subject,
      access: grantRegistryAccess(scopes, account.grants)
    });

    return { token, access_token: token, expires_in: expiresIn, issued_at: issuedAt.toISOString() };
  }

  async #authenticate(credentials: BasicCredentials | undefined): Promise<Account | Refusal> {
    if (!credentials) return { refused: "no_basic_credentials", kind: "unknown" };
    if (this.#isSharedUsername(credentials.username)) return this.#authenticateShared(credentials);

    const [, kind, id] = SCOPED_USERNAME.exec(credentials.username) ?? [];

    if (kind === "build" || kind === "pull") {
      if (!UUID.test(id)) return { refused: "malformed_username", kind };

      return kind === "build" ? await this.#authenticateBuild(id, credentials.password) : await this.#authenticatePull(id, credentials.password);
    }

    return { refused: "unknown_credentials", kind: "unknown" };
  }

  async #authenticateBuild(buildId: string, secret: string): Promise<Account | Refusal> {
    const build = await this.appBuildRepository.findById(buildId);

    if (!build || !matchesRegistrySecret(secret, build.registrySecretHash)) return { refused: "unknown_credentials", kind: "build", id: buildId };
    if (build.status !== "building" || !build.startedAt) return { refused: "build_not_building", kind: "build", id: buildId };
    if (Date.now() > build.startedAt.getTime() + this.config.GIT_DEPLOYMENTS_BUILD_TIMEOUT_MINUTES * MINUTE_MS + BUILD_CREDENTIAL_GRACE_MS) {
      return { refused: "build_time_limit_passed", kind: "build", id: buildId };
    }

    const runImageRepository = this.#runImageRepository;

    return {
      subject: buildRegistryUsernameOf(buildId),
      grants: [
        { repository: appRepositoryOf(build.appId), actions: ["pull", "push"] },
        ...(runImageRepository ? [{ repository: runImageRepository, actions: ["pull"] as const }] : [])
      ]
    };
  }

  async #authenticatePull(credentialId: string, secret: string): Promise<Account | Refusal> {
    const credential = await this.registryCredentialRepository.findById(credentialId);

    if (!credential || !matchesRegistrySecret(secret, credential.secretHash)) return { refused: "unknown_credentials", kind: "pull", id: credentialId };
    if (credential.revokedAt) return { refused: "credential_revoked", kind: "pull", id: credentialId };

    return { subject: pullRegistryUsernameOf(credentialId), grants: [{ repository: appRepositoryOf(credential.appId), actions: ["pull"] }] };
  }

  #isSharedUsername(username: string): boolean {
    return username === this.config.GIT_DEPLOYMENTS_REGISTRY_USERNAME;
  }

  #authenticateShared({ username, password }: BasicCredentials): Account | Refusal {
    const sharedPassword = this.config.GIT_DEPLOYMENTS_REGISTRY_PASSWORD;

    if (!sharedPassword || !digestsMatch(password, sharedPassword)) return { refused: "unknown_credentials", kind: "shared" };

    return { subject: username, grants: SHARED_CREDENTIAL_GRANTS };
  }

  /** The run image's repository when it lives in this registry, which a build mounts the run image's layers from. */
  get #runImageRepository(): string | undefined {
    const runImage = this.config.GIT_DEPLOYMENTS_RUN_IMAGE;
    const host = this.config.GIT_DEPLOYMENTS_REGISTRY_HOST;

    if (!runImage || !host || !runImage.startsWith(`${host}/`)) return undefined;

    return runImage
      .slice(host.length + 1)
      .replace(/@.*$/, "")
      .replace(/:[^/]*$/, "");
  }
}

function parseBasicCredentials(authorization: string | undefined): BasicCredentials | undefined {
  const [, encoded] = BASIC_AUTHORIZATION.exec(authorization ?? "") ?? [];

  if (!encoded) return undefined;

  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  const separator = decoded.indexOf(":");

  return separator > 0 ? { username: decoded.slice(0, separator), password: decoded.slice(separator + 1) } : undefined;
}

function digestsMatch(actual: string, expected: string): boolean {
  return timingSafeEqual(createHash("sha256").update(actual).digest(), createHash("sha256").update(expected).digest());
}
