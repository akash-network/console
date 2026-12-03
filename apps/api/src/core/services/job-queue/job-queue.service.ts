import { redactQueryError } from "@akashnetwork/logging";
import { createMongoAbility, type MongoAbility, type RawRuleOf } from "@casl/ability";
import { context, propagation, SpanStatusCode, trace } from "@opentelemetry/api";
import {
  type ConstructorOptions as PgBossConstructorOptions,
  type JobWithMetadata as PgBossJobWithMetadata,
  PgBoss,
  Queue as PgBossQueue,
  type QueueResult as PgBossQueueResult,
  SendOptions as PgBossSendOptions,
  WorkOptions as PgBossWorkOptions
} from "pg-boss";
import type { Sql } from "postgres";
import { Disposable, inject, InjectionToken, singleton } from "tsyringe";

import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { CoreConfigService } from "../core-config/core-config.service";
import { ExecutionContextService } from "../execution-context/execution-context.service";
import { TxService } from "../tx/tx.service";

export const PG_BOSS_TOKEN: InjectionToken<PgBoss> = Symbol("pgBoss");

type QueueRetryOptions = Pick<PgBossQueue, "retryLimit" | "retryBackoff" | "retryDelay" | "retryDelayMax">;

/** pg-boss multiplies its backoff by `retryDelay` and defaults it to 0, which would collapse every retry gap to zero. */
const QUEUE_RETRY_OPTIONS: QueueRetryOptions = {
  retryLimit: 5,
  retryBackoff: true,
  retryDelay: 30,
  retryDelayMax: 5 * 60
};

export const PG_BOSS_FEATURES_KEPT_OFF = { reindex: false, openTelemetry: { enabled: false } } satisfies PgBossConstructorOptions;

const DEFAULT_QUEUE_POLICY: NonNullable<PgBossQueue["policy"]> = "standard";

const RETRY_OPTION_KEYS = Object.keys(QUEUE_RETRY_OPTIONS) as (keyof QueueRetryOptions)[];

function retryOptionsOf(queue: QueueRetryOptions) {
  return RETRY_OPTION_KEYS.map(key => [key, queue[key]] as const);
}

function assertOneHandlerPerQueue(handlers: JobHandler<Job>[]): void {
  const seenQueueNames = new Set<string>();

  for (const handler of handlers) {
    const queueName = handler.accepts[JOB_NAME];
    if (seenQueueNames.has(queueName)) {
      throw new Error(`JobQueue does not support multiple handlers for the same queue: ${queueName}`);
    }
    seenQueueNames.add(queueName);
  }
}

const NUL_BYTE = "\u0000";

function withoutNulBytes(text: string): string {
  return text.replaceAll(NUL_BYTE, " ");
}

function carriesNulByte(value: unknown, seen: WeakSet<object>): boolean {
  if (typeof value === "string") return value.includes(NUL_BYTE);
  if (value === null || typeof value !== "object" || seen.has(value)) return false;

  seen.add(value);
  const serializedFields = value instanceof Error ? [value.message, value.stack, value.cause, ...Object.values(value)] : Object.values(value);

  return serializedFields.some(field => carriesNulByte(field, seen));
}

function describeRejection(value: unknown): string {
  try {
    return typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return "unserializable rejection";
  }
}

type StorableError = Error & { code?: string | number; status?: string | number; originalError?: StorableError };

type FailedJobError = Error & { code?: unknown; status?: unknown; originalError?: unknown };

const STORABLE_ERROR_FIELDS = ["code", "status"] as const;

/** pg-boss serializes the whole thrown value into the job's jsonb output, so an error keeps only the fields that explain it, never a request's headers or body, and nothing carries a NUL, which Postgres rejects. */
function toStorableError(error: unknown): unknown {
  if (error instanceof Error) return rebuildStorableError(error, new WeakSet());
  if (!carriesNulByte(error, new WeakSet())) return error;

  return withoutNulBytes(describeRejection(error));
}

function rebuildStorableError(error: FailedJobError, seen: WeakSet<Error>): StorableError {
  seen.add(error);
  const storable: StorableError = new Error(withoutNulBytes(error.message));
  storable.name = error.name;
  storable.stack = error.stack === undefined ? undefined : withoutNulBytes(error.stack);

  for (const field of STORABLE_ERROR_FIELDS) {
    const value = error[field];
    if (typeof value === "string") storable[field] = withoutNulBytes(value);
    if (typeof value === "number") storable[field] = value;
  }

  if (error.cause instanceof Error && !seen.has(error.cause)) storable.cause = rebuildStorableError(error.cause, seen);
  if (error.originalError instanceof Error && !seen.has(error.originalError)) storable.originalError = rebuildStorableError(error.originalError, seen);

  return storable;
}

type WorkerError = Error & { queue: string; worker: string };

/** pg-boss stamps `queue` and `worker` together, and only on an error that escaped a worker loop: a failed fetch, or a completion or failure write it could not make. */
function isWorkerError(error: Error): error is WorkerError {
  return "queue" in error;
}

@singleton()
export class JobQueueService implements Disposable {
  private readonly pgBoss: PgBoss;
  private handlers?: JobHandler<Job>[];
  private readonly tracer = trace.getTracer("job-queue");
  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    @inject(LOGGER_FACTORY) createLogger: CreateLogger,
    private readonly coreConfig: CoreConfigService,
    private readonly executionContextService: ExecutionContextService,
    private readonly txService: TxService,
    @inject(PG_BOSS_TOKEN, { isOptional: true }) pgBoss?: PgBoss
  ) {
    this.logger = createLogger({ context: JobQueueService.name });
    this.pgBoss =
      pgBoss ??
      new PgBoss({
        connectionString: this.coreConfig.get("POSTGRES_DB_URI"),
        schema: this.coreConfig.get("POSTGRES_BACKGROUND_JOBS_SCHEMA"),
        schedule: false,
        ...PG_BOSS_FEATURES_KEPT_OFF,
        max: this.coreConfig.get("POSTGRES_BACKGROUND_JOBS_POOL_SIZE"),
        connectionTimeoutMillis: this.coreConfig.get("POSTGRES_BACKGROUND_JOBS_CONNECT_TIMEOUT") * 1000
      });
  }

  async registerHandlers(handlers: JobHandler<Job>[]): Promise<void> {
    assertOneHandlerPerQueue(handlers);
    const liveQueues = await this.#readLiveQueues(handlers);
    await this.#createMissingQueues(handlers, liveQueues);
    await this.#convergeRetryOptions(handlers, liveQueues);
    this.handlers = handlers.slice(0);
  }

  /** Every API pod runs this on boot, so creating queues in parallel lets a rollout claim a full pg-boss pool per pod from the shared database. */
  async #createMissingQueues(handlers: JobHandler<Job>[], liveQueues: Map<string, PgBossQueueResult>): Promise<void> {
    for (const handler of handlers) {
      const queueName = handler.accepts[JOB_NAME];
      if (liveQueues.has(queueName)) continue;

      await this.pgBoss.createQueue(queueName, { ...QUEUE_RETRY_OPTIONS, policy: handler.policy });
    }
  }

  /** `createQueue` never touches a queue that already exists, so settings corrected in code reach production only from here. */
  async #convergeRetryOptions(handlers: JobHandler<Job>[], liveQueues: Map<string, PgBossQueueResult>): Promise<void> {
    for (const handler of handlers) {
      const queue = liveQueues.get(handler.accepts[JOB_NAME]);
      if (!queue) continue;

      await this.#convergePolicy(queue, handler.policy ?? DEFAULT_QUEUE_POLICY);

      if (retryOptionsOf(queue).every(([key, value]) => value === QUEUE_RETRY_OPTIONS[key])) continue;

      try {
        await this.pgBoss.updateQueue(queue.name, QUEUE_RETRY_OPTIONS);
        this.logger.info({
          event: "JOB_QUEUE_RETRY_OPTIONS_CONVERGED",
          queue: queue.name,
          from: Object.fromEntries(retryOptionsOf(queue)),
          to: QUEUE_RETRY_OPTIONS
        });
      } catch (error) {
        this.logger.error({ event: "JOB_QUEUE_RETRY_OPTIONS_CONVERGE_FAILED", queue: queue.name, error });
      }
    }
  }

  /** pg-boss refuses this through `updateQueue` because a partitioned queue's own table only carries the index of the policy it was created with; the shared table of every unpartitioned queue carries all of them. */
  async #convergePolicy(queue: PgBossQueueResult, declaredPolicy: NonNullable<PgBossQueue["policy"]>): Promise<void> {
    if (queue.policy === declaredPolicy) return;

    if (queue.partition) {
      this.logger.warn({ event: "JOB_QUEUE_POLICY_UNCHANGEABLE", queue: queue.name, declared: declaredPolicy, live: queue.policy });
      return;
    }

    const schema = this.coreConfig.get("POSTGRES_BACKGROUND_JOBS_SCHEMA");

    try {
      await this.pgBoss.getDb().executeSql(`UPDATE ${schema}.queue SET policy = $2, updated_on = now() WHERE name = $1`, [queue.name, declaredPolicy]);
      this.logger.info({ event: "JOB_QUEUE_POLICY_CONVERGED", queue: queue.name, from: queue.policy, to: declaredPolicy });
    } catch (error) {
      this.logger.error({ event: "JOB_QUEUE_POLICY_CONVERGE_FAILED", queue: queue.name, error });
    }
  }

  /** A failed read reports no live queues, so every queue is still created and drift correction waits for the next boot instead of keeping the workers down. */
  async #readLiveQueues(handlers: JobHandler<Job>[]): Promise<Map<string, PgBossQueueResult>> {
    try {
      const queues = await this.pgBoss.getQueues(handlers.map(handler => handler.accepts[JOB_NAME]));
      return new Map(queues.map(queue => [queue.name, queue]));
    } catch (error) {
      this.logger.error({ event: "JOB_QUEUE_READ_FAILED", error });
      return new Map();
    }
  }

  /**
   * Enqueue a job to the queue.
   *
   * @example
   * ```ts
   * class NotificationJob implements Job {
   *   static readonly [JOB_NAME] = 'notifications';
   *
   *   constructor(
   *     public readonly data: {
   *       type: 'email';
   *       to: string;
   *       subject: string;
   *       body: string;
   *     }
   *   ) {}
   * }
   *
   * const job = new NotificationJob({
   *   type: 'email',
   *   to: 'user@example.com',
   *   subject: 'Welcome!',
   *   body: 'Thanks for signing up'
   * });
   *
   * await jobQueue.enqueue(job);
   * ```
   *
   * @param job - The job to enqueue.
   * @param options - The custom options to enqueue the job with.
   */
  async enqueue(job: Job, options?: EnqueueOptions): Promise<string | null> {
    const connection = this.txService.getConnection();
    const groupedOptions = { ...options, ...(job.group && { group: { id: job.group } }) };
    const jobId = await this.pgBoss.send({
      name: job.name,
      data: { ...job.data, version: job.version },
      options: { ...groupedOptions, db: connection ? this.#toTransactionDb(connection) : undefined }
    });

    this.logger.info({
      event: "JOB_ENQUEUED",
      job,
      jobId,
      options: groupedOptions
    });

    return jobId;
  }

  #toTransactionDb(connection: Sql): NonNullable<EnqueueOptions["db"]> {
    return {
      async executeSql(text, values) {
        return { rows: await connection.unsafe(text, values as Parameters<typeof connection.unsafe>[1]) };
      }
    };
  }

  async cancel(name: string, id: string): Promise<void> {
    try {
      await this.pgBoss.cancel(name, id);
      this.logger.info({
        event: "JOB_CANCELLED",
        jobId: id,
        name
      });
    } catch (error) {
      if (this.isTerminalStateError(error)) {
        this.logger.warn({
          event: "JOB_CANCEL_FAILED",
          jobId: id,
          name,
          error
        });
      } else {
        throw error;
      }
    }
  }

  /** Singleton keys of the queue's jobs that have not finished: queued, waiting on a retry, or running. */
  async findPendingSingletonKeys(name: string): Promise<Set<string>> {
    const connection = this.txService.getConnection();
    const db = connection ? this.#toTransactionDb(connection) : await this.pgBoss.getDb();
    const schema = this.coreConfig.get("POSTGRES_BACKGROUND_JOBS_SCHEMA");
    const result = (await db.executeSql(
      `
        SELECT DISTINCT singleton_key
        FROM ${schema}.job
        WHERE name = $1
          AND state IN ('created', 'retry', 'active')
          AND singleton_key IS NOT NULL
      `,
      [name]
    )) as { rows: { singleton_key: string }[] };

    return new Set(result.rows.map(row => row.singleton_key));
  }

  /** The data of the job under this key that has not finished: queued, waiting on a retry, or running. */
  async findPendingJobData<T extends Job>(jobType: JobType<T>, singletonKey: string): Promise<JobPayload<T> | undefined> {
    const connection = this.txService.getConnection();
    const db = connection ? this.#toTransactionDb(connection) : await this.pgBoss.getDb();
    const schema = this.coreConfig.get("POSTGRES_BACKGROUND_JOBS_SCHEMA");
    const result = (await db.executeSql(
      `
        SELECT data
        FROM ${schema}.job
        WHERE name = $1
          AND singleton_key = $2
          AND state IN ('created', 'retry', 'active')
        LIMIT 1
      `,
      [jobType[JOB_NAME], singletonKey]
    )) as { rows: { data: JobPayload<T> }[] };

    return result.rows[0]?.data;
  }

  /** `completedOn` stays null while the job is queued, waiting on a retry or running; a job pg-boss no longer keeps is not found. */
  async findJob<T extends Job>(jobType: JobType<T>, id: string): Promise<{ completedOn: Date | null } | undefined> {
    const connection = this.txService.getConnection();
    const db = connection ? this.#toTransactionDb(connection) : await this.pgBoss.getDb();
    const schema = this.coreConfig.get("POSTGRES_BACKGROUND_JOBS_SCHEMA");
    const result = (await db.executeSql(
      `
        SELECT completed_on
        FROM ${schema}.job
        WHERE name = $1
          AND id = $2
      `,
      [jobType[JOB_NAME], id]
    )) as { rows: { completed_on: Date | null }[] };
    const [job] = result.rows;

    return job && { completedOn: job.completed_on };
  }

  /** Singleton keys of the queue's jobs that finished at or after `since`, which reaches back only as far as pg-boss keeps finished jobs. */
  async findRecentlyFinishedSingletonKeys(query: { name: string; since: Date }): Promise<Set<string>> {
    const connection = this.txService.getConnection();
    const db = connection ? this.#toTransactionDb(connection) : await this.pgBoss.getDb();
    const schema = this.coreConfig.get("POSTGRES_BACKGROUND_JOBS_SCHEMA");
    const result = (await db.executeSql(
      `
        SELECT DISTINCT singleton_key
        FROM ${schema}.job
        WHERE name = $1
          AND state IN ('completed', 'failed')
          AND completed_on >= $2::timestamptz
          AND singleton_key IS NOT NULL
      `,
      [query.name, query.since.toISOString()]
    )) as { rows: { singleton_key: string }[] };

    return new Set(result.rows.map(row => row.singleton_key));
  }

  /** Whether a job under this key is still waiting, so `cancelCreatedBy` can call it off, and will not come due before `notDueBefore`. */
  async hasWaitingSingleton(query: { name: string; singletonKey: string; notDueBefore: Date }): Promise<boolean> {
    const connection = this.txService.getConnection();
    const db = connection ? this.#toTransactionDb(connection) : await this.pgBoss.getDb();
    const schema = this.coreConfig.get("POSTGRES_BACKGROUND_JOBS_SCHEMA");
    const result = (await db.executeSql(
      `
        SELECT 1
        FROM ${schema}.job
        WHERE name = $1
          AND singleton_key = $2
          AND state IN ('created', 'retry')
          AND start_after > $3::timestamptz
        LIMIT 1
      `,
      [query.name, query.singletonKey, query.notDueBefore.toISOString()]
    )) as { rows: unknown[] };

    return result.rows.length > 0;
  }

  /** Raises the jobs still waiting under this key and makes them due now in one statement, where a cancel followed by an enqueue that fails leaves the key with no job. */
  async prioritizeWaitingBy(query: { name: string; singletonKey: string; priority: number }): Promise<number> {
    const connection = this.txService.getConnection();
    const db = connection ? this.#toTransactionDb(connection) : await this.pgBoss.getDb();
    const schema = this.coreConfig.get("POSTGRES_BACKGROUND_JOBS_SCHEMA");
    const result = (await db.executeSql(
      `
        UPDATE ${schema}.job
        SET priority = $3,
          start_after = now()
        WHERE name = $1
          AND singleton_key = $2
          AND state IN ('created', 'retry')
        RETURNING id
      `,
      [query.name, query.singletonKey, query.priority]
    )) as { rows: { id: string }[] };

    this.logger.info({ event: "JOBS_PRIORITIZED", name: query.name, priority: query.priority, jobIds: result.rows.map(row => row.id) });

    return result.rows.length;
  }

  async cancelCreatedBy(query: { name: string; singletonKey: string }): Promise<void> {
    const connection = this.txService.getConnection();
    const db = connection ? this.#toTransactionDb(connection) : await this.pgBoss.getDb();
    const schema = this.coreConfig.get("POSTGRES_BACKGROUND_JOBS_SCHEMA");
    const result = (await db.executeSql(
      `
        WITH results as (
          UPDATE ${schema}.job
          SET completed_on = now(),
            state = 'cancelled'
          WHERE name = $1
            AND state IN ('created', 'retry')
            AND singleton_key = $2
          RETURNING id
        )
        SELECT id FROM results
      `,
      [query.name, query.singletonKey]
    )) as { rows: { id: string }[] };

    this.logger.info({
      event: "JOBS_CANCELLED",
      jobIds: result.rows.map(r => r.id)
    });
  }

  async complete(name: string, id: string): Promise<void> {
    try {
      await this.pgBoss.complete(name, id);
      this.logger.info({
        event: "JOB_COMPLETED",
        jobId: id,
        name
      });
    } catch (error) {
      if (this.isTerminalStateError(error)) {
        this.logger.warn({
          event: "JOB_COMPLETE_FAILED",
          jobId: id,
          name,
          error
        });
      } else {
        throw error;
      }
    }
  }

  private isTerminalStateError(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false;
    }

    const terminalStatePatterns = [
      /job.+not found/i,
      /job.+already.+completed/i,
      /job.+already.+cancelled/i,
      /job.+already.+failed/i,
      /job.+in.+terminal.+state/i,
      /cannot.+cancel.+job/i,
      /cannot.+complete.+job/i
    ];

    return terminalStatePatterns.some(pattern => pattern.test(error.message));
  }

  /** Starts jobs processing */
  async startWorkers({ concurrency, ...options }: ProcessOptions = {}): Promise<void> {
    if (!this.handlers) throw new Error("Handlers not registered. Register handlers first.");

    const workerOptions = {
      ...options,
      batchSize: 1,
      includeMetadata: true as const
    };
    const jobs = this.handlers.map(async handler => {
      const queueName = handler.accepts[JOB_NAME];
      const queueWorkerOptions = { ...workerOptions, groupConcurrency: handler.groupConcurrency };
      const workersPromises = Array.from({ length: handler.concurrency ?? concurrency ?? 2 }).map(() =>
        this.pgBoss.work<JobPayload<Job>, void, typeof queueWorkerOptions>(queueName, queueWorkerOptions, async ([job]) => {
          await this.#executeWithOtelContext(queueName, job.id, async () => {
            await this.executionContextService.runWithContext(async () => {
              this.executionContextService.set("CURRENT_USER", {
                id: "bg-job-user",
                bio: "",
                email: "bg-job-user@akash.network",
                emailVerified: false,
                stripeCustomerId: "",
                subscribedToNewsletter: false,
                createdAt: new Date(),
                lastActiveAt: new Date(),
                lastIp: null,
                lastUserAgent: null,
                lastFingerprint: null,
                youtubeUsername: null,
                twitterUsername: null,
                githubUsername: null,
                onboardingSkippedAt: null,
                fairUsePolicyAcceptedAt: null,
                productUpdatesUnsubscribedAt: null,
                getStartedDismissedAt: null,
                agentSetupCopiedAt: null,
                githubStarPromptedAt: null,
                whatsNewSeenReleaseIds: [],
                timezone: null,
                timezonePickedAt: null,
                lastUsedOrganizationId: null,
                accountStatus: "active",
                teamOrganizationLimit: null,
                projectsPerOrganizationLimit: null,
                userId: "system:bg-job-user",
                username: "___bg_job_user___",
                trial: false
              });
              this.logger.info({
                event: "JOB_STARTED",
                jobId: job.id
              });
              try {
                this.executionContextService.set("ABILITY", createMongoAbility<MongoAbility>(handler.requiresPermission(job.data)));
                await handler.handle(job.data, { id: job.id, retryCount: job.retryCount, retryLimit: job.retryLimit });
                this.logger.info({
                  event: "JOB_DONE",
                  jobId: job.id
                });
              } catch (error) {
                this.logger.error({
                  event: "JOB_FAILED",
                  jobId: job.id,
                  queue: queueName,
                  isFinalAttempt: job.retryCount >= job.retryLimit,
                  error
                });
                throw toStorableError(redactQueryError(error));
              }
            });
          });
        })
      );

      await Promise.all(workersPromises);
    });

    await Promise.all(jobs);
  }

  async #executeWithOtelContext<T>(queueName: string, jobId: string, handler: () => Promise<T>): Promise<T> {
    const span = this.tracer.startSpan(`job.${queueName}`);
    span.setAttribute("job.id", jobId);
    span.setAttribute("job.name", queueName);

    const activeContext = context.active();
    const baggage = propagation.createBaggage().setEntry("job.id", { value: jobId });
    const contextWithBaggage = propagation.setBaggage(activeContext, baggage);
    const contextWithSpan = trace.setSpan(contextWithBaggage, span);

    try {
      const result = await context.with(contextWithSpan, async () => {
        return await handler();
      });
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (error) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message : String(error)
      });
      span.recordException(error instanceof Error ? error : new Error(String(error)));
      throw error;
    } finally {
      span.end();
    }
  }

  async dispose(): Promise<void> {
    await this.pgBoss.stop();
  }

  /**
   * Configures tables and initializes schedules
   */
  async setup(): Promise<void> {
    this.logger.info({ event: "JOB_QUEUE_STARTING" });
    this.pgBoss.on("error", error => {
      if (isWorkerError(error)) {
        this.logger.error({ event: "JOB_QUEUE_WORKER_ERROR", queue: error.queue, worker: error.worker, error });
        return;
      }
      this.logger.error({ event: "JOB_QUEUE_ERROR", error });
    });
    await this.pgBoss.start();
    this.logger.info({ event: "JOB_QUEUE_STARTED" });
  }

  async ping(): Promise<void> {
    await this.pgBoss.getDb().executeSql("SELECT 1", []);
  }
}

export interface Job {
  /**
   * Version must be changed only if the job data structure changes in a way that would cause a backwards incompatible change.
   * Corresponding job handler must be updated to support the new version of Job payload.
   */
  version: number;
  name: string;
  data: Record<string, unknown>;
  /** The jobs sharing a group count together against their handler's `groupConcurrency`. */
  readonly group?: string;
}

export type JobPayload<T extends Job> = T["data"] & { version: T["version"] };

export const JOB_NAME = Symbol("name");

export type JobType<T extends Job> = {
  new (...args: any[]): T;
  [JOB_NAME]: string;
};

/** `retryCount` counts the retries already made, so the attempt that fails for good is the one where it equals `retryLimit`. */
export type JobMeta = Pick<PgBossJobWithMetadata, "id" | "retryCount" | "retryLimit">;

export type JobPermissions = RawRuleOf<MongoAbility>[];

export interface JobHandler<T extends Job> {
  accepts: JobType<T>;
  concurrency?: ProcessOptions["concurrency"];
  policy?: PgBossQueue["policy"];
  /** How many jobs of one group may run at once across every worker of every pod; a job without a group is never held back. */
  groupConcurrency?: number;
  /** Declared rules gate rather than filter: `accessibleBy` refuses outright any action its rules omit, so a declaration covers everything the handler's services ask for. */
  requiresPermission(payload: JobPayload<T>): JobPermissions;
  handle(payload: JobPayload<T>, job?: JobMeta): Promise<void>;
}

export type EnqueueOptions = Omit<PgBossSendOptions, "group">;
export interface ProcessOptions extends Omit<PgBossWorkOptions, "batchSize" | "groupConcurrency" | "localGroupConcurrency"> {
  /**
   * The number of workers to start. Defaults to 2.
   * Specify higher concurrency to process jobs faster. Specify 1 to process jobs one by one.
   */
  concurrency?: number;
}
