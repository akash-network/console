import createError from "http-errors";
import { LRUCache } from "lru-cache";
import { singleton } from "tsyringe";

import { cacheRegistry, nominalEntrySizing } from "@src/caching/cache-registry";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { type GitDeploymentConfig, InjectGitDeploymentConfig } from "@src/git-deployment/providers/config.provider";

const WINDOW_MS = 60 * 60 * 1000;
const MAX_TRACKED_PRINCIPALS = 100_000;
/** A count and a timestamp under a user or organization id, so the registry ranks this cache far below the ones holding response payloads. */
const SPEND_ENTRY_BYTES = 128;

type Spend = { requests: number; windowEndsAt: number };
type Principal = { key: string; limit: number };
type PrincipalSpend = Principal & { spend: Spend };

/** Keeps one user or organization from spending GITHUB_PAT's GitHub rate limit, which every organization and the template gallery share. */
@singleton()
export class GithubSharedTokenBudget {
  readonly #spends: LRUCache<string, Spend>;

  constructor(
    @InjectGitDeploymentConfig() private readonly config: GitDeploymentConfig,
    private readonly executionContextService: ExecutionContextService
  ) {
    this.#spends = new LRUCache<string, Spend>({
      max: MAX_TRACKED_PRINCIPALS,
      ttl: WINDOW_MS,
      ...nominalEntrySizing(MAX_TRACKED_PRINCIPALS, SPEND_ENTRY_BYTES)
    });
    cacheRegistry.register(GithubSharedTokenBudget.name, this.#spends);
  }

  /** Counts one GitHub request against the current user and organization, refusing it when either has spent its hour. */
  charge(): void {
    const now = Date.now();
    const spends = this.#principals().map(principal => ({ ...principal, spend: this.#spendOf(principal.key, now) }));
    const exhausted = spends.filter(({ limit, spend }) => spend.requests >= limit);

    if (exhausted.length) throw budgetExceededError(exhausted, now);

    for (const { key, spend } of spends) {
      spend.requests += 1;
      this.#spends.set(key, spend);
    }
  }

  #spendOf(key: string, now: number): Spend {
    const spend = this.#spends.get(key);

    return spend && spend.windowEndsAt > now ? spend : { requests: 0, windowEndsAt: now + WINDOW_MS };
  }

  #principals(): Principal[] {
    if (!this.executionContextService.hasContext()) return [];

    const userId = this.executionContextService.get("CURRENT_USER")?.id;
    const organizationId = this.executionContextService.get("ORGANIZATION_CONTEXT")?.organizationId;
    const principals: Principal[] = [];

    if (userId) principals.push({ key: `user:${userId}`, limit: this.config.GIT_DEPLOYMENTS_GITHUB_PAT_USER_REQUESTS_PER_HOUR });
    if (organizationId)
      principals.push({ key: `organization:${organizationId}`, limit: this.config.GIT_DEPLOYMENTS_GITHUB_PAT_ORGANIZATION_REQUESTS_PER_HOUR });

    return principals;
  }
}

function budgetExceededError(exhausted: PrincipalSpend[], now: number) {
  const retryAfterMs = Math.max(...exhausted.map(({ spend }) => spend.windowEndsAt - now));

  return createError(429, "Too many GitHub reads for public repositories in the last hour. Try again later, or connect the repository's GitHub account.", {
    errorCode: "github_budget_exceeded",
    headers: { "Retry-After": String(Math.ceil(retryAfterMs / 1000)) }
  });
}
