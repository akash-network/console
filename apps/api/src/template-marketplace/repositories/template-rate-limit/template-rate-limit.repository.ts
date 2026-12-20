import { and, desc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { TxService } from "@src/core/services";
import type { RateLimitedTemplateAction } from "@src/template-marketplace/model-schemas/template-rate-limit-event/template-rate-limit-event.schema";

export type { RateLimitedTemplateAction };

export type RateLimitScope = { userId: string } | { organizationId: string };

export type SlidingWindowLimit = { max: number; windowSeconds: number };

export type RateLimitedActor = { userId: string; organizationId: string };

@singleton()
export class TemplateRateLimitRepository {
  constructor(
    @InjectPg() private readonly pg: ApiPgDatabase,
    @InjectPgTable("TemplateRateLimitEvents") private readonly events: ApiPgTables["TemplateRateLimitEvents"],
    private readonly txManager: TxService
  ) {}

  get #cursor() {
    return this.txManager.getPgTx() || this.pg;
  }

  /** Answers the seconds until the oldest action over the limit leaves the window, or nothing while there is room. */
  async findSecondsUntilRoom(
    action: RateLimitedTemplateAction,
    scope: RateLimitScope,
    { max, windowSeconds }: SlidingWindowLimit
  ): Promise<number | undefined> {
    const window = sql`make_interval(secs => ${windowSeconds})`;
    const [newestOverLimit] = await this.#cursor
      .select({ secondsUntilRoom: sql<string>`ceil(extract(epoch from ${this.events.happenedAt} + ${window} - now()))` })
      .from(this.events)
      .where(and(eq(this.events.action, action), this.#isInScope(scope), gt(this.events.happenedAt, sql`now() - ${window}`)))
      .orderBy(desc(this.events.happenedAt))
      .offset(max - 1)
      .limit(1);

    return newestOverLimit ? Math.max(1, Number(newestOverLimit.secondsUntilRoom)) : undefined;
  }

  async record(action: RateLimitedTemplateAction, { userId, organizationId }: RateLimitedActor): Promise<void> {
    await this.#cursor.insert(this.events).values({ action, userId, organizationId });
  }

  /** Also drops expired events of deleted organizations, which no organization would prune otherwise. */
  async pruneOutsideWindow(action: RateLimitedTemplateAction, organizationId: string, windowSeconds: number): Promise<void> {
    await this.#cursor
      .delete(this.events)
      .where(
        and(
          or(eq(this.events.organizationId, organizationId), isNull(this.events.organizationId)),
          eq(this.events.action, action),
          lte(this.events.happenedAt, sql`now() - make_interval(secs => ${windowSeconds})`)
        )
      );
  }

  #isInScope(scope: RateLimitScope) {
    return "userId" in scope ? eq(this.events.userId, scope.userId) : eq(this.events.organizationId, scope.organizationId);
  }
}
