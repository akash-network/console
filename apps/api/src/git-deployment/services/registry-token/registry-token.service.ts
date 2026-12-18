import createError from "http-errors";
import { singleton } from "tsyringe";

import { appRepositoryOf, type RegistryAccess, type SignedRegistryAction } from "@src/git-deployment/lib/registry-token/registry-scope";
import { type RegistryTokenSettings, RegistryTokenSigner, type SignedRegistryToken } from "@src/git-deployment/lib/registry-token/registry-token";
import { type GitDeploymentConfig, InjectGitDeploymentConfig } from "@src/git-deployment/providers/config.provider";

export const CONSOLE_PULL_TOKEN_TTL_SECONDS = 60;
export const CONSOLE_REGISTRY_SUBJECT = "console-api";
export const CONSOLE_PRUNER_SUBJECT = "console-pruner";

/** Signs tokens for the registry Console runs, once every setting that token auth needs is present. */
@singleton()
export class RegistryTokenService {
  #signer: RegistryTokenSigner | undefined;

  constructor(@InjectGitDeploymentConfig() private readonly config: GitDeploymentConfig) {}

  get isConfigured(): boolean {
    return !!this.#settings;
  }

  async sign({
    subject,
    access,
    ttlSeconds,
    notAfter
  }: {
    subject: string;
    access: RegistryAccess[];
    ttlSeconds?: number;
    notAfter?: Date;
  }): Promise<SignedRegistryToken> {
    const now = Date.now();
    const configuredTtlSeconds = ttlSeconds ?? this.config.GIT_DEPLOYMENTS_REGISTRY_TOKEN_TTL_SECONDS;

    return await this.#signerOrThrow().sign({
      subject,
      access,
      ttlSeconds: notAfter ? Math.max(0, Math.min(configuredTtlSeconds, secondsOf(notAfter.getTime()) - secondsOf(now))) : configuredTtlSeconds,
      now
    });
  }

  /** Console reads what a build pushed with a token of its own instead of asking its own realm. */
  async signConsolePullToken(appId: string): Promise<string | undefined> {
    return await this.#signConsoleToken(CONSOLE_REGISTRY_SUBJECT, appId, ["pull"]);
  }

  async signConsolePruneToken(appId: string): Promise<string | undefined> {
    return await this.#signConsoleToken(CONSOLE_PRUNER_SUBJECT, appId, ["pull", "delete"]);
  }

  async #signConsoleToken(subject: string, appId: string, actions: SignedRegistryAction[]): Promise<string | undefined> {
    if (!this.isConfigured) return undefined;

    const { token } = await this.sign({
      subject,
      access: [{ type: "repository", name: appRepositoryOf(appId), actions }],
      ttlSeconds: CONSOLE_PULL_TOKEN_TTL_SECONDS
    });

    return token;
  }

  #signerOrThrow(): RegistryTokenSigner {
    const settings = this.#settings;

    if (!settings) {
      throw createError(503, "The image registry of this Console environment does not use token auth", { errorCode: "registry_token_auth_not_configured" });
    }

    this.#signer ??= new RegistryTokenSigner(settings);

    return this.#signer;
  }

  get #settings(): RegistryTokenSettings | undefined {
    const {
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_PRIVATE_KEY: privateKey,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_CERTIFICATE: certificate,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_SERVICE: service,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_ISSUER: issuer
    } = this.config;

    return privateKey && certificate && service && issuer ? { privateKey, certificate, service, issuer } : undefined;
  }
}

function secondsOf(epochMs: number): number {
  return Math.floor(epochMs / 1000);
}
