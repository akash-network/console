import { type MongoAbility, subject } from "@casl/ability";
import { faker } from "@faker-js/faker";
import type { Span, Tracer } from "@opentelemetry/api";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { AxiosError, AxiosHeaders } from "axios";
import { DrizzleQueryError } from "drizzle-orm";
import createError from "http-errors";
import type { JobWithMetadata, PgBoss, QueueResult, WorkWithMetadataHandler } from "pg-boss";
import type { Sql } from "postgres";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { mock, mockDeep, type MockProxy } from "vitest-mock-extended";

import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { CoreConfigService } from "../core-config/core-config.service";
import type { ExecutionContextService } from "../execution-context/execution-context.service";
import type { TxService } from "../tx/tx.service";
import { type EnqueueOptions, type Job, JOB_NAME, type JobHandler, type JobPayload, type JobPermissions, JobQueueService } from "./job-queue.service";

const DEPLOYMENT_INSERT = 'insert into "deployment_settings" ("dseq", "sealed_secrets") values ($1, $2)';
const REDACTED_DEPLOYMENT_INSERT_MESSAGE = `Failed query: ${DEPLOYMENT_INSERT}\nparams: 42, <redacted string>`;

describe(JobQueueService.name, () => {
  describe("registerHandlers", () => {
    it("creates queues for all handlers and stores them", async () => {
      const handleFn = vi.fn().mockResolvedValue(undefined);
      const handler = new TestHandler(handleFn);
      const { service, pgBoss } = setup();

      await service.registerHandlers([handler]);

      expect(pgBoss.createQueue).toHaveBeenCalledWith("test", {
        retryBackoff: true,
        retryDelay: 30,
        retryDelayMax: 5 * 60,
        retryLimit: 5,
        policy: undefined
      });
    });

    it("handles multiple handlers", async () => {
      const handler1 = new TestHandler(vi.fn().mockResolvedValue(undefined));
      const handler2 = new AnotherTestHandler(vi.fn().mockResolvedValue(undefined));
      const { service, pgBoss } = setup();

      await service.registerHandlers([handler1, handler2]);

      expect(pgBoss.createQueue).toHaveBeenCalledTimes(2);
      expect(pgBoss.createQueue).toHaveBeenCalledWith("test", {
        retryBackoff: true,
        retryDelay: 30,
        retryDelayMax: 5 * 60,
        retryLimit: 5,
        policy: undefined
      });
      expect(pgBoss.createQueue).toHaveBeenCalledWith("another", {
        retryBackoff: true,
        retryDelay: 30,
        retryDelayMax: 5 * 60,
        retryLimit: 5,
        policy: undefined
      });
    });

    it("throws error when multiple handlers register for the same queue", async () => {
      const handleFn1 = vi.fn().mockResolvedValue(undefined);
      const handleFn2 = vi.fn().mockResolvedValue(undefined);
      const handler1 = new TestHandler(handleFn1);
      const handler2 = new TestHandler(handleFn2);
      const { service, pgBoss } = setup();

      await expect(service.registerHandlers([handler1, handler2])).rejects.toThrow("JobQueue does not support multiple handlers for the same queue: test");
      expect(pgBoss.getQueues).not.toHaveBeenCalled();
      expect(pgBoss.createQueue).not.toHaveBeenCalled();
    });

    it("creates only the queues that do not exist yet", async () => {
      const { service, pgBoss } = setup({ queues: [liveQueue()] });

      await service.registerHandlers([new TestHandler(vi.fn()), new AnotherTestHandler(vi.fn())]);

      expect(pgBoss.createQueue).toHaveBeenCalledTimes(1);
      expect(pgBoss.createQueue).toHaveBeenCalledWith("another", expect.objectContaining({ retryDelay: 30 }));
    });

    it("creates missing queues one at a time", async () => {
      const { service, pgBoss } = setup();
      let finishFirstCreation: () => void = () => {};
      vi.mocked(pgBoss.createQueue).mockImplementationOnce(
        () =>
          new Promise<void>(resolve => {
            finishFirstCreation = resolve;
          })
      );

      const registration = service.registerHandlers([new TestHandler(vi.fn()), new AnotherTestHandler(vi.fn())]);
      await new Promise(resolve => setImmediate(resolve));

      expect(pgBoss.createQueue).toHaveBeenCalledTimes(1);
      finishFirstCreation();
      await registration;
      expect(pgBoss.createQueue).toHaveBeenCalledTimes(2);
    });

    it("creates every queue when it cannot read which ones exist", async () => {
      const { service, pgBoss } = setup();
      vi.mocked(pgBoss.getQueues).mockRejectedValue(new Error("read failed"));

      await service.registerHandlers([new TestHandler(vi.fn()), new AnotherTestHandler(vi.fn())]);

      expect(pgBoss.createQueue).toHaveBeenCalledWith("test", expect.objectContaining({ retryDelay: 30 }));
      expect(pgBoss.createQueue).toHaveBeenCalledWith("another", expect.objectContaining({ retryDelay: 30 }));
    });

    it("creates the queue with its handler's policy", async () => {
      const { service, pgBoss } = setup();

      await service.registerHandlers([new SingletonTestHandler(vi.fn())]);

      expect(pgBoss.createQueue).toHaveBeenCalledWith("test", expect.objectContaining({ policy: "singleton" }));
    });

    it("converges an existing queue onto the current retry settings", async () => {
      const { service, pgBoss, logger } = setup({ queues: [liveQueue({ retryDelay: 0 })] });

      await service.registerHandlers([new TestHandler(vi.fn())]);

      expect(pgBoss.updateQueue).toHaveBeenCalledWith("test", {
        retryBackoff: true,
        retryDelay: 30,
        retryDelayMax: 5 * 60,
        retryLimit: 5
      });
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "JOB_QUEUE_RETRY_OPTIONS_CONVERGED", queue: "test" }));
    });

    it("never asks pg-boss to change a policy it refuses to change", async () => {
      const { service, pgBoss } = setup({ queues: [liveQueue({ retryDelay: 0 })] });

      await service.registerHandlers([new SingletonTestHandler(vi.fn())]);

      const [, options] = vi.mocked(pgBoss.updateQueue).mock.calls[0];
      expect(Object.keys(options as object)).not.toContain("policy");
    });

    it("leaves a queue that already carries the current retry settings alone", async () => {
      const { service, pgBoss } = setup({ queues: [liveQueue()] });

      await service.registerHandlers([new TestHandler(vi.fn())]);

      expect(pgBoss.updateQueue).not.toHaveBeenCalled();
    });

    it("reads the live queue settings once for all handlers", async () => {
      const { service, pgBoss } = setup();

      await service.registerHandlers([new TestHandler(vi.fn()), new AnotherTestHandler(vi.fn())]);

      expect(pgBoss.getQueues).toHaveBeenCalledTimes(1);
      expect(pgBoss.getQueues).toHaveBeenCalledWith(["test", "another"]);
    });

    it("rewrites the policy of an unpartitioned live queue onto the one its handler declares", async () => {
      const { service, pgBoss, logger } = setup({ queues: [liveQueue({ policy: "standard", partition: false })] });

      await service.registerHandlers([new SingletonTestHandler(vi.fn())]);

      expect(pgBoss.getDb().executeSql).toHaveBeenCalledWith(expect.stringMatching(/UPDATE \S+\.queue SET policy = \$2/), ["test", "singleton"]);
      expect(logger.info).toHaveBeenCalledWith({ event: "JOB_QUEUE_POLICY_CONVERGED", queue: "test", from: "standard", to: "singleton" });
    });

    it("rewrites the policy back to standard for a handler that stopped declaring one", async () => {
      const { service, pgBoss } = setup({ queues: [liveQueue({ policy: "singleton", partition: false })] });

      await service.registerHandlers([new TestHandler(vi.fn())]);

      expect(pgBoss.getDb().executeSql).toHaveBeenCalledWith(expect.stringContaining("SET policy = $2"), ["test", "standard"]);
    });

    it("leaves the policy of a live queue that already matches its handler untouched", async () => {
      const { service, pgBoss } = setup({ queues: [liveQueue({ policy: "singleton", partition: false })] });

      await service.registerHandlers([new SingletonTestHandler(vi.fn())]);

      expect(pgBoss.getDb().executeSql).not.toHaveBeenCalled();
    });

    it("warns instead of rewriting the policy of a partitioned queue, whose table lacks the other policies' indexes", async () => {
      const { service, pgBoss, logger } = setup({ queues: [liveQueue({ policy: "standard", partition: true })] });

      await service.registerHandlers([new SingletonTestHandler(vi.fn())]);

      expect(pgBoss.getDb().executeSql).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith({
        event: "JOB_QUEUE_POLICY_UNCHANGEABLE",
        queue: "test",
        declared: "singleton",
        live: "standard"
      });
    });

    it("still converges the retry settings when the policy rewrite fails", async () => {
      const error = new Error("update failed");
      const { service, pgBoss, logger } = setup({ queues: [liveQueue({ policy: "standard", partition: false, retryDelay: 0 })] });
      vi.mocked(pgBoss.getDb().executeSql).mockRejectedValue(error);

      await service.registerHandlers([new SingletonTestHandler(vi.fn())]);

      expect(logger.error).toHaveBeenCalledWith({ event: "JOB_QUEUE_POLICY_CONVERGE_FAILED", queue: "test", error });
      expect(pgBoss.updateQueue).toHaveBeenCalledWith("test", expect.objectContaining({ retryDelay: 30 }));
    });

    it("starts workers even when it cannot converge the queue settings", async () => {
      const error = new Error("update failed");
      const { service, pgBoss, logger } = setup({ queues: [liveQueue({ retryDelay: 0 })] });
      vi.mocked(pgBoss.updateQueue).mockRejectedValue(error);

      await service.registerHandlers([new TestHandler(vi.fn())]);

      expect(logger.error).toHaveBeenCalledWith({ event: "JOB_QUEUE_RETRY_OPTIONS_CONVERGE_FAILED", queue: "test", error });
      await expect(service.startWorkers()).resolves.toBeUndefined();
    });

    it("converges the remaining queues when one of them refuses to update", async () => {
      const error = new Error("update failed");
      const { service, pgBoss } = setup({
        queues: [liveQueue({ retryDelay: 0 }), liveQueue({ name: "another", retryDelay: 0 })]
      });
      vi.mocked(pgBoss.updateQueue).mockRejectedValueOnce(error).mockResolvedValue(undefined);

      await service.registerHandlers([new TestHandler(vi.fn()), new AnotherTestHandler(vi.fn())]);

      expect(pgBoss.updateQueue).toHaveBeenCalledTimes(2);
      expect(pgBoss.updateQueue).toHaveBeenLastCalledWith("another", expect.objectContaining({ retryDelay: 30 }));
    });

    it("starts workers even when it cannot read the live queue settings", async () => {
      const error = new Error("read failed");
      const { service, pgBoss, logger } = setup();
      vi.mocked(pgBoss.getQueues).mockRejectedValue(error);

      await service.registerHandlers([new TestHandler(vi.fn())]);

      expect(logger.error).toHaveBeenCalledWith({ event: "JOB_QUEUE_READ_FAILED", error });
      expect(pgBoss.updateQueue).not.toHaveBeenCalled();
      await expect(service.startWorkers()).resolves.toBeUndefined();
    });
  });

  describe("enqueue", () => {
    it("logs job enqueued event and sends job to PgBoss", async () => {
      const job = new TestJob({
        message: "Hello World",
        userId: "user-123"
      });
      const { service, pgBoss, logger } = setup();
      vi.spyOn(pgBoss, "send").mockResolvedValue("job-id-123");

      const result = await service.enqueue(job, { startAfter: new Date() });

      expect(pgBoss.send).toHaveBeenCalledWith({
        name: job.name,
        data: { ...job.data, version: job.version },
        options: { startAfter: expect.any(Date), db: undefined }
      });
      expect(logger.info).toHaveBeenCalledWith({
        event: "JOB_ENQUEUED",
        job,
        jobId: "job-id-123",
        options: { startAfter: expect.any(Date) }
      });
      expect(result).toBe("job-id-123");
    });

    it("sends job without options", async () => {
      const job = new TestJob({
        message: "Hello World",
        userId: "user-123"
      });
      const { service, pgBoss } = setup();
      vi.spyOn(pgBoss, "send").mockResolvedValue("job-id-456");

      const result = await service.enqueue(job);

      expect(pgBoss.send).toHaveBeenCalledWith({
        name: job.name,
        data: { ...job.data, version: job.version },
        options: { db: undefined }
      });
      expect(result).toBe("job-id-456");
    });

    it("sends a job that names a group under that group, so its handler's group concurrency counts it", async () => {
      const job = new GroupedTestJob({ message: "Hello World", userId: "user-123" });
      const { service, pgBoss, logger } = setup();

      await service.enqueue(job, { singletonKey: "close.user-123.1" });

      expect(pgBoss.send).toHaveBeenCalledWith({
        name: job.name,
        data: { ...job.data, version: job.version },
        options: { singletonKey: "close.user-123.1", group: { id: "user-123" }, db: undefined }
      });
      expect(logger.info).toHaveBeenCalledWith({
        event: "JOB_ENQUEUED",
        job,
        jobId: "job-id",
        options: { singletonKey: "close.user-123.1", group: { id: "user-123" } }
      });
    });

    it("takes a job's group only from the job", () => {
      expectTypeOf<EnqueueOptions>().not.toHaveProperty("group");
    });

    it("enqueues the job on the ambient transaction connection when one is active", async () => {
      const job = new TestJob({ message: "Hello World", userId: "user-123" });
      const unsafe = vi.fn().mockResolvedValue([{ id: "job-1" }]);
      const connection = { unsafe } as unknown as Sql;
      const { service, pgBoss, txService } = setup();
      txService.getConnection.mockReturnValue(connection);
      const send = vi.spyOn(pgBoss, "send").mockResolvedValue("job-id-789");

      await service.enqueue(job);

      const { db } = (send.mock.calls[0][0] as unknown as { options: EnqueueOptions }).options;
      await db!.executeSql("INSERT INTO job VALUES ($1)", ["payload"]);
      expect(unsafe).toHaveBeenCalledWith("INSERT INTO job VALUES ($1)", ["payload"]);
    });
  });

  describe("cancel", () => {
    it("cancels a job", async () => {
      const { service, pgBoss, logger } = setup();
      const jobId = faker.string.uuid();
      vi.spyOn(pgBoss, "cancel").mockResolvedValue({});

      await service.cancel("test", jobId);

      expect(pgBoss.cancel).toHaveBeenCalledWith("test", jobId);
      expect(logger.info).toHaveBeenCalledWith({
        event: "JOB_CANCELLED",
        jobId,
        name: "test"
      });
    });

    it("logs warning when trying to cancel a job in terminal state", async () => {
      const { service, pgBoss, logger } = setup();
      const jobId = faker.string.uuid();
      const error = new Error("job already cancelled");
      vi.spyOn(pgBoss, "cancel").mockRejectedValue(error);

      await service.cancel("test", jobId);

      expect(pgBoss.cancel).toHaveBeenCalledWith("test", jobId);
      expect(logger.warn).toHaveBeenCalledWith({
        event: "JOB_CANCEL_FAILED",
        jobId,
        name: "test",
        error
      });
    });

    it("re-throws error when cancel fails for reasons other than terminal state", async () => {
      const { service, pgBoss } = setup();
      const jobId = faker.string.uuid();
      const error = new Error("database connection failed");
      vi.spyOn(pgBoss, "cancel").mockRejectedValue(error);

      await expect(service.cancel("test", jobId)).rejects.toThrow(error);
      expect(pgBoss.cancel).toHaveBeenCalledWith("test", jobId);
    });
  });

  describe("findPendingSingletonKeys", () => {
    it("returns the singleton keys of the queue's unfinished jobs", async () => {
      const { service, pgBoss, txService } = setup();
      txService.getConnection.mockReturnValue(undefined);
      const executeSql = vi.fn().mockResolvedValue({ rows: [{ singleton_key: "singleton-1" }, { singleton_key: "singleton-2" }] });
      vi.spyOn(pgBoss, "getDb").mockReturnValue({ executeSql });

      await expect(service.findPendingSingletonKeys("test-job")).resolves.toEqual(new Set(["singleton-1", "singleton-2"]));

      expect(executeSql).toHaveBeenCalledWith(expect.stringContaining("state IN ('created', 'retry', 'active')"), ["test-job"]);
    });

    it("reads the singleton keys on the ambient transaction connection when one is active", async () => {
      const { service, pgBoss, txService } = setup();
      const unsafe = vi.fn().mockResolvedValue([{ singleton_key: "singleton-1" }]);
      txService.getConnection.mockReturnValue({ unsafe } as unknown as Sql);
      const getDb = vi.spyOn(pgBoss, "getDb");

      await expect(service.findPendingSingletonKeys("test-job")).resolves.toEqual(new Set(["singleton-1"]));

      expect(unsafe).toHaveBeenCalledWith(expect.stringContaining("SELECT DISTINCT singleton_key"), ["test-job"]);
      expect(getDb).not.toHaveBeenCalled();
    });
  });

  describe("findPendingJobData", () => {
    it("returns the data of the unfinished job under the key", async () => {
      const { service, pgBoss, txService } = setup();
      txService.getConnection.mockReturnValue(undefined);
      const executeSql = vi.fn().mockResolvedValue({ rows: [{ data: { message: "hello", version: 1 } }] });
      vi.spyOn(pgBoss, "getDb").mockReturnValue({ executeSql });

      await expect(service.findPendingJobData(TestJob, "singleton-1")).resolves.toEqual({ message: "hello", version: 1 });

      expect(executeSql).toHaveBeenCalledWith(expect.stringContaining("state IN ('created', 'retry', 'active')"), [TestJob[JOB_NAME], "singleton-1"]);
    });

    it("returns nothing when no unfinished job holds the key", async () => {
      const { service, pgBoss, txService } = setup();
      txService.getConnection.mockReturnValue(undefined);
      vi.spyOn(pgBoss, "getDb").mockReturnValue({ executeSql: vi.fn().mockResolvedValue({ rows: [] }) });

      await expect(service.findPendingJobData(TestJob, "singleton-1")).resolves.toBeUndefined();
    });

    it("reads the job on the ambient transaction connection when one is active", async () => {
      const { service, pgBoss, txService } = setup();
      const unsafe = vi.fn().mockResolvedValue([{ data: { message: "hello", version: 1 } }]);
      txService.getConnection.mockReturnValue({ unsafe } as unknown as Sql);
      const getDb = vi.spyOn(pgBoss, "getDb");

      await expect(service.findPendingJobData(TestJob, "singleton-1")).resolves.toEqual({ message: "hello", version: 1 });

      expect(unsafe).toHaveBeenCalledWith(expect.stringContaining("AND singleton_key = $2"), [TestJob[JOB_NAME], "singleton-1"]);
      expect(getDb).not.toHaveBeenCalled();
    });
  });

  describe("findJob", () => {
    it("returns when the job of the queue under the id finished", async () => {
      const { service, pgBoss, txService } = setup();
      const completedOn = new Date("2026-10-07T12:00:00.000Z");
      txService.getConnection.mockReturnValue(undefined);
      const executeSql = vi.fn().mockResolvedValue({ rows: [{ completed_on: completedOn }] });
      vi.spyOn(pgBoss, "getDb").mockReturnValue({ executeSql });

      await expect(service.findJob(TestJob, "job-1")).resolves.toEqual({ completedOn });

      expect(executeSql).toHaveBeenCalledWith(expect.stringMatching(/SELECT completed_on\s+FROM \S+\.job\s+WHERE name = \$1\s+AND id = \$2/), [
        TestJob[JOB_NAME],
        "job-1"
      ]);
    });

    it("returns nothing when the queue holds no job under the id", async () => {
      const { service, pgBoss, txService } = setup();
      txService.getConnection.mockReturnValue(undefined);
      vi.spyOn(pgBoss, "getDb").mockReturnValue({ executeSql: vi.fn().mockResolvedValue({ rows: [] }) });

      await expect(service.findJob(TestJob, "job-1")).resolves.toBeUndefined();
    });

    it("reads the job on the ambient transaction connection when one is active", async () => {
      const { service, pgBoss, txService } = setup();
      const unsafe = vi.fn().mockResolvedValue([{ completed_on: null }]);
      txService.getConnection.mockReturnValue({ unsafe } as unknown as Sql);
      const getDb = vi.spyOn(pgBoss, "getDb");

      await expect(service.findJob(TestJob, "job-1")).resolves.toEqual({ completedOn: null });

      expect(unsafe).toHaveBeenCalledWith(expect.stringContaining("AND id = $2"), [TestJob[JOB_NAME], "job-1"]);
      expect(getDb).not.toHaveBeenCalled();
    });
  });

  describe("findRecentlyFinishedSingletonKeys", () => {
    it("returns the singleton keys of the queue's jobs that finished since the instant given", async () => {
      const { service, pgBoss, txService } = setup();
      txService.getConnection.mockReturnValue(undefined);
      const executeSql = vi.fn().mockResolvedValue({ rows: [{ singleton_key: "singleton-1" }] });
      vi.spyOn(pgBoss, "getDb").mockReturnValue({ executeSql });

      await expect(service.findRecentlyFinishedSingletonKeys({ name: "test-job", since: new Date("2026-01-01T00:00:00.000Z") })).resolves.toEqual(
        new Set(["singleton-1"])
      );

      expect(executeSql).toHaveBeenCalledWith(expect.stringContaining("state IN ('completed', 'failed')"), ["test-job", "2026-01-01T00:00:00.000Z"]);
    });

    it("reads the singleton keys on the ambient transaction connection when one is active", async () => {
      const { service, pgBoss, txService } = setup();
      const unsafe = vi.fn().mockResolvedValue([{ singleton_key: "singleton-1" }]);
      txService.getConnection.mockReturnValue({ unsafe } as unknown as Sql);
      const getDb = vi.spyOn(pgBoss, "getDb");

      await expect(service.findRecentlyFinishedSingletonKeys({ name: "test-job", since: new Date("2026-01-01T00:00:00.000Z") })).resolves.toEqual(
        new Set(["singleton-1"])
      );

      expect(unsafe).toHaveBeenCalledWith(expect.stringContaining("completed_on >= $2::timestamptz"), ["test-job", "2026-01-01T00:00:00.000Z"]);
      expect(getDb).not.toHaveBeenCalled();
    });
  });

  describe("hasWaitingSingleton", () => {
    it("asks for a job under the key that no worker holds yet and that is not due before the instant given", async () => {
      const { service, pgBoss, txService } = setup();
      txService.getConnection.mockReturnValue(undefined);
      const executeSql = vi.fn().mockResolvedValue({ rows: [{ "?column?": 1 }] });
      vi.spyOn(pgBoss, "getDb").mockReturnValue({ executeSql });

      await expect(
        service.hasWaitingSingleton({ name: "test-job", singletonKey: "singleton-1", notDueBefore: new Date("2026-01-01T00:03:00.000Z") })
      ).resolves.toBe(true);

      expect(executeSql).toHaveBeenCalledWith(expect.stringContaining("state IN ('created', 'retry')"), [
        "test-job",
        "singleton-1",
        "2026-01-01T00:03:00.000Z"
      ]);
      expect(executeSql).toHaveBeenCalledWith(expect.stringContaining("start_after > $3"), expect.anything());
    });

    it("reports no job when nothing under the key is still waiting", async () => {
      const { service, pgBoss, txService } = setup();
      txService.getConnection.mockReturnValue(undefined);
      vi.spyOn(pgBoss, "getDb").mockReturnValue({ executeSql: vi.fn().mockResolvedValue({ rows: [] }) });

      await expect(
        service.hasWaitingSingleton({ name: "test-job", singletonKey: "singleton-1", notDueBefore: new Date("2026-01-01T00:03:00.000Z") })
      ).resolves.toBe(false);
    });

    it("reads on the ambient transaction connection when one is active", async () => {
      const { service, pgBoss, txService } = setup();
      const unsafe = vi.fn().mockResolvedValue([{ "?column?": 1 }]);
      txService.getConnection.mockReturnValue({ unsafe } as unknown as Sql);
      const getDb = vi.spyOn(pgBoss, "getDb");

      await expect(
        service.hasWaitingSingleton({ name: "test-job", singletonKey: "singleton-1", notDueBefore: new Date("2026-01-01T00:03:00.000Z") })
      ).resolves.toBe(true);

      expect(unsafe).toHaveBeenCalledWith(expect.stringContaining("singleton_key = $2"), ["test-job", "singleton-1", "2026-01-01T00:03:00.000Z"]);
      expect(getDb).not.toHaveBeenCalled();
    });
  });

  describe("prioritizeWaitingBy", () => {
    it("raises the jobs under the key that no worker holds yet, makes them due now and reports how many", async () => {
      const { service, pgBoss, txService, logger } = setup();
      txService.getConnection.mockReturnValue(undefined);
      const executeSql = vi.fn().mockResolvedValue({ rows: [{ id: "job-1" }, { id: "job-2" }] });
      vi.spyOn(pgBoss, "getDb").mockReturnValue({ executeSql });

      await expect(service.prioritizeWaitingBy({ name: "test-job", singletonKey: "singleton-1", priority: 3 })).resolves.toBe(2);

      expect(executeSql).toHaveBeenCalledTimes(1);
      expect(executeSql).toHaveBeenCalledWith(expect.stringContaining("state IN ('created', 'retry')"), ["test-job", "singleton-1", 3]);
      expect(executeSql).toHaveBeenCalledWith(expect.stringMatching(/SET priority = \$3,\s+start_after = now\(\)/), expect.anything());
      expect(logger.info).toHaveBeenCalledWith({ event: "JOBS_PRIORITIZED", name: "test-job", priority: 3, jobIds: ["job-1", "job-2"] });
    });

    it("reports none when nothing under the key is still waiting", async () => {
      const { service, pgBoss, txService } = setup();
      txService.getConnection.mockReturnValue(undefined);
      vi.spyOn(pgBoss, "getDb").mockReturnValue({ executeSql: vi.fn().mockResolvedValue({ rows: [] }) });

      await expect(service.prioritizeWaitingBy({ name: "test-job", singletonKey: "singleton-1", priority: 3 })).resolves.toBe(0);
    });

    it("writes on the ambient transaction connection when one is active", async () => {
      const { service, pgBoss, txService } = setup();
      const unsafe = vi.fn().mockResolvedValue([{ id: "job-1" }]);
      txService.getConnection.mockReturnValue({ unsafe } as unknown as Sql);
      const getDb = vi.spyOn(pgBoss, "getDb");

      await expect(service.prioritizeWaitingBy({ name: "test-job", singletonKey: "singleton-1", priority: 3 })).resolves.toBe(1);

      expect(unsafe).toHaveBeenCalledWith(expect.stringContaining("singleton_key = $2"), ["test-job", "singleton-1", 3]);
      expect(getDb).not.toHaveBeenCalled();
    });
  });

  describe("cancelCreatedBy", () => {
    it("cancels created jobs on the pg-boss connection when no transaction is active", async () => {
      const { service, pgBoss, txService } = setup();
      txService.getConnection.mockReturnValue(undefined);
      const executeSql = vi.fn().mockResolvedValue({ rows: [{ id: "job-1" }] });
      const getDb = vi.spyOn(pgBoss, "getDb").mockReturnValue({ executeSql });

      await service.cancelCreatedBy({ name: "test-job", singletonKey: "singleton-1" });

      expect(getDb).toHaveBeenCalled();
      expect(executeSql).toHaveBeenCalledWith(expect.stringContaining("state = 'cancelled'"), ["test-job", "singleton-1"]);
    });

    it("cancels a job waiting on a retry, not only one that has never run", async () => {
      const { service, pgBoss, txService } = setup();
      txService.getConnection.mockReturnValue(undefined);
      const executeSql = vi.fn().mockResolvedValue({ rows: [] });
      vi.spyOn(pgBoss, "getDb").mockReturnValue({ executeSql });

      await service.cancelCreatedBy({ name: "test-job", singletonKey: "singleton-1" });

      expect(executeSql).toHaveBeenCalledWith(expect.stringContaining("state IN ('created', 'retry')"), ["test-job", "singleton-1"]);
    });

    it("cancels created jobs on the ambient transaction connection when one is active", async () => {
      const { service, pgBoss, txService } = setup();
      const unsafe = vi.fn().mockResolvedValue([{ id: "job-1" }]);
      const connection = { unsafe } as unknown as Sql;
      txService.getConnection.mockReturnValue(connection);
      const getDb = vi.spyOn(pgBoss, "getDb");

      await service.cancelCreatedBy({ name: "test-job", singletonKey: "singleton-1" });

      expect(unsafe).toHaveBeenCalledWith(expect.stringContaining("state = 'cancelled'"), ["test-job", "singleton-1"]);
      expect(getDb).not.toHaveBeenCalled();
    });
  });

  describe("complete()", () => {
    it("completes a job and logs completion", async () => {
      const { service, pgBoss, logger } = setup();
      const jobId = faker.string.uuid();
      pgBoss.complete = vi.fn().mockResolvedValue(undefined);

      await service.complete("test", jobId);

      expect(pgBoss.complete).toHaveBeenCalledWith("test", jobId);
      expect(logger.info).toHaveBeenCalledWith({
        event: "JOB_COMPLETED",
        jobId,
        name: "test"
      });
    });

    it("logs warning when trying to complete a job in terminal state", async () => {
      const { service, pgBoss, logger } = setup();
      const jobId = faker.string.uuid();
      const error = new Error("job already completed");
      pgBoss.complete = vi.fn().mockRejectedValue(error);

      await service.complete("test", jobId);

      expect(pgBoss.complete).toHaveBeenCalledWith("test", jobId);
      expect(logger.warn).toHaveBeenCalledWith({
        event: "JOB_COMPLETE_FAILED",
        jobId,
        name: "test",
        error
      });
    });

    it("re-throws error when complete fails for reasons other than terminal state", async () => {
      const { service, pgBoss } = setup();
      const jobId = faker.string.uuid();
      const error = new Error("database connection failed");
      pgBoss.complete = vi.fn().mockRejectedValue(error);

      await expect(service.complete("test", jobId)).rejects.toThrow(error);
      expect(pgBoss.complete).toHaveBeenCalledWith("test", jobId);
    });
  });

  describe("startWorkers", () => {
    it("throws error when handlers are not registered", async () => {
      const { service } = setup();

      await expect(service.startWorkers()).rejects.toThrow("Handlers not registered. Register handlers first.");
    });

    it("processes job successfully", async () => {
      const handleFn = vi.fn().mockResolvedValue(undefined);
      const handler = new TestHandler(handleFn);
      const { service, pgBoss, logger } = setup();

      const job = { id: "1", retryCount: 2, retryLimit: 5, data: { message: "Job 1", userId: "user-1" } };

      vi.spyOn(pgBoss, "work").mockImplementation(async (queueName: string, options: unknown, processFn: WorkWithMetadataHandler<unknown>) => {
        await processFn([job as JobWithMetadata<unknown>]);
        return "work-id";
      });

      await service.registerHandlers([handler]);
      await service.startWorkers({ concurrency: 5 });

      expect(pgBoss.createQueue).toHaveBeenCalledWith("test", {
        retryBackoff: true,
        retryDelay: 30,
        retryDelayMax: 5 * 60,
        retryLimit: 5,
        policy: undefined
      });
      expect(pgBoss.work).toHaveBeenCalledTimes(5);
      expect(pgBoss.work).toHaveBeenCalledWith("test", { batchSize: 1, includeMetadata: true }, expect.any(Function));
      expect(logger.info).toHaveBeenCalledWith({
        event: "JOB_STARTED",
        jobId: job.id
      });
      expect(handleFn).toHaveBeenCalledTimes(5);
      expect(handleFn).toHaveBeenCalledWith({ message: "Job 1", userId: "user-1" }, { id: job.id, retryCount: 2, retryLimit: 5 });
      expect(logger.info).toHaveBeenCalledWith({
        event: "JOB_DONE",
        jobId: job.id
      });
    });

    it("starts each queue's workers with the group concurrency its handler declares", async () => {
      const { service, pgBoss } = setup();
      await service.registerHandlers([new GroupLimitedTestHandler(vi.fn()), new AnotherTestHandler(vi.fn())]);

      await service.startWorkers({ concurrency: 2 });

      expect(pgBoss.work).toHaveBeenCalledWith("test", { batchSize: 1, includeMetadata: true, groupConcurrency: 1 }, expect.any(Function));
      expect(pgBoss.work).toHaveBeenCalledWith("another", { batchSize: 1, includeMetadata: true, groupConcurrency: undefined }, expect.any(Function));
    });

    it("handles job failures and logs errors", async () => {
      const error = new Error("Job processing failed");
      const handleFn = vi.fn().mockRejectedValue(error);
      const handler = new TestHandler(handleFn);
      const { service, pgBoss, logger } = setup();

      const job = { id: "1", retryCount: 2, retryLimit: 5, data: { message: "Job 1", userId: "user-1" } };

      vi.spyOn(pgBoss, "work").mockImplementation(async (queueName: string, options: unknown, processFn: WorkWithMetadataHandler<unknown>) => {
        await processFn([job as JobWithMetadata<unknown>]);
        return "work-id";
      });

      await service.registerHandlers([handler]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      expect(result.status).toBe("rejected");
      expect((result as PromiseRejectedResult).reason).toMatchObject({ name: "Error", message: "Job processing failed", stack: error.stack });
      expect(logger.error).toHaveBeenCalledWith({
        event: "JOB_FAILED",
        jobId: job.id,
        queue: "test",
        isFinalAttempt: false,
        error
      });
      expect(handleFn).toHaveBeenCalledTimes(1);
      expect(handleFn).toHaveBeenCalledWith({ message: "Job 1", userId: "user-1" }, { id: job.id, retryCount: 2, retryLimit: 5 });
    });

    it("marks the failure of a job's last attempt as final", async () => {
      const error = new Error("Job processing failed");
      const { service, pgBoss, logger } = setup();
      const job = { id: "1", retryCount: 5, retryLimit: 5, data: { message: "Job 1", userId: "user-1" } };

      vi.spyOn(pgBoss, "work").mockImplementation(async (queueName: string, options: unknown, processFn: WorkWithMetadataHandler<unknown>) => {
        await processFn([job as JobWithMetadata<unknown>]);
        return "work-id";
      });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(error))]);
      await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      expect(logger.error).toHaveBeenCalledWith({ event: "JOB_FAILED", jobId: job.id, queue: "test", isFinalAttempt: true, error });
    });

    it("rethrows a NUL-free copy of a failing handler's error so pg-boss can store it", async () => {
      const error = new Error("Failed query: insert params: cmd=tr '\u0000' ' '");
      error.name = "DrizzleQueryError";
      error.stack = "DrizzleQueryError: \u0000\n    at insert";
      const { service, pgBoss, logger } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(error))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      const thrown = (result as PromiseRejectedResult).reason as Error;
      expect(thrown).not.toBe(error);
      expect(thrown.name).toBe("DrizzleQueryError");
      expect(thrown.message).toBe("Failed query: insert params: cmd=tr ' ' ' '");
      expect(thrown.stack).toBe("DrizzleQueryError:  \n    at insert");
      expect(logger.error).toHaveBeenCalledWith({ event: "JOB_FAILED", jobId: expect.any(String), queue: "test", isFinalAttempt: false, error });
    });

    it("rethrows a failed query's error without its params or the row its driver error reported, so pg-boss stores neither", async () => {
      const error = failedDeploymentInsert();
      const { service, pgBoss, logger } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(error))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      const thrown = (result as PromiseRejectedResult).reason as DrizzleQueryError;
      expect(thrown.message).toBe(REDACTED_DEPLOYMENT_INSERT_MESSAGE);
      expect(thrown).not.toHaveProperty("params");
      expect(thrown.cause).toHaveProperty("code", "23502");
      expect(thrown.cause).not.toHaveProperty("detail");
      expect(logger.error).toHaveBeenCalledWith({ event: "JOB_FAILED", jobId: expect.any(String), queue: "test", isFinalAttempt: false, error });
    });

    it("records a failed query on the job's span with its params redacted", async () => {
      const { service, pgBoss, span } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(failedDeploymentInsert()))]);
      await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      expect(span.setStatus).toHaveBeenCalledWith({ code: SpanStatusCode.ERROR, message: REDACTED_DEPLOYMENT_INSERT_MESSAGE });
      expect(span.recordException).toHaveBeenCalledWith(
        expect.objectContaining({ message: REDACTED_DEPLOYMENT_INSERT_MESSAGE, stack: expect.not.stringContaining("sealed-token") })
      );
    });

    it("rewrites the error when only its stack carries a NUL byte", async () => {
      const error = new Error("insert failed");
      error.stack = "Error: insert failed\n    at params: \u0000";
      const { service, pgBoss } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(error))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      const thrown = (result as PromiseRejectedResult).reason as Error;
      expect(thrown).not.toBe(error);
      expect(thrown.message).toBe("insert failed");
      expect(thrown.stack).toBe("Error: insert failed\n    at params:  ");
    });

    it("rewrites the error when only its message carries a NUL byte", async () => {
      const error = new Error("insert failed: \u0000");
      error.stack = "Error: insert failed\n    at insert";
      const { service, pgBoss } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(error))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      const thrown = (result as PromiseRejectedResult).reason as Error;
      expect(thrown).not.toBe(error);
      expect(thrown.message).toBe("insert failed:  ");
      expect(thrown.stack).toBe("Error: insert failed\n    at insert");
    });

    it("leaves the stack missing when the original error has none", async () => {
      const error = new Error("insert failed: \u0000");
      error.stack = undefined;
      const { service, pgBoss } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(error))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      const thrown = (result as PromiseRejectedResult).reason as Error;
      expect(thrown.message).toBe("insert failed:  ");
      expect(thrown.stack).toBeUndefined();
    });

    it("drops a cause that is not an error", async () => {
      const error = new Error("insert failed", { cause: { headers: { "x-api-key": "signer-key" } } });
      const { service, pgBoss } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(error))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      const thrown = (result as PromiseRejectedResult).reason as Error;
      expect(thrown.message).toBe("insert failed");
      expect(thrown).not.toHaveProperty("cause");
    });

    it("rethrows a failed request's error without the request's headers or body, so pg-boss stores neither", async () => {
      const requestError = failedSignerRequest();
      const error = new Error("signer failed", { cause: requestError });
      const { service, pgBoss } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(error))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      const thrown = (result as PromiseRejectedResult).reason as Error;
      expect(thrown.message).toBe("signer failed");
      expect(thrown.cause).toEqual(expect.objectContaining({ name: "AxiosError", message: requestError.message, code: "ERR_BAD_RESPONSE", status: 503 }));
      expect(JSON.stringify(thrown.cause, Object.getOwnPropertyNames(thrown.cause))).not.toMatch(/signer-key|sealed-secret/);
    });

    it("keeps the status and the original error of an http error without the original's request", async () => {
      const error = createError(400, "insufficient funds", { originalError: new Error("signer failed", { cause: failedSignerRequest() }) });
      const { service, pgBoss } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(error))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      const thrown = (result as PromiseRejectedResult).reason as Error & { status: number; originalError: Error };
      expect(thrown).toMatchObject({ name: "BadRequestError", message: "insufficient funds", status: 400 });
      expect(thrown.originalError.message).toBe("signer failed");
      expect(thrown.originalError.cause).toEqual(expect.objectContaining({ code: "ERR_BAD_RESPONSE" }));
      expect(thrown.originalError.cause).not.toHaveProperty("config");
    });

    it("drops an original error that is not an error", async () => {
      const error = Object.assign(new Error("insufficient funds"), { originalError: { config: { headers: { "x-api-key": "signer-key" } } } });
      const { service, pgBoss } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(error))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      expect((result as PromiseRejectedResult).reason).not.toHaveProperty("originalError");
    });

    it("keeps a numeric code and drops one that is not a string or a number", async () => {
      const error = Object.assign(new Error("chain refused"), { code: 5, status: { reason: "refused" } });
      const { service, pgBoss } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(error))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      const thrown = (result as PromiseRejectedResult).reason as Error;
      expect(thrown).toHaveProperty("code", 5);
      expect(thrown).not.toHaveProperty("status");
    });

    it("strips NUL bytes out of a string code", async () => {
      const error = Object.assign(new Error("insert failed"), { code: "22P05\u0000" });
      const { service, pgBoss } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(error))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      expect((result as PromiseRejectedResult).reason).toHaveProperty("code", "22P05 ");
    });

    it("stores an error whose cause and original error point back at it only once", async () => {
      const error = new Error("loop") as Error & { originalError?: Error };
      error.cause = error;
      error.originalError = error;
      const { service, pgBoss } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(error))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      const thrown = (result as PromiseRejectedResult).reason as Error;
      expect(thrown.message).toBe("loop");
      expect(thrown).not.toHaveProperty("cause");
      expect(thrown).not.toHaveProperty("originalError");
    });

    it("rethrows a non-Error rejection as it is", async () => {
      const { service, pgBoss } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue("boom"))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      expect((result as PromiseRejectedResult).reason).toBe("boom");
    });

    it("rewrites the error when a NUL byte sits only in a field of its own, as a failed insert's params do", async () => {
      const error = Object.assign(new Error("insert failed"), { params: ["cmd=tr '\u0000' ' '"] });
      const { service, pgBoss } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(error))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      const thrown = (result as PromiseRejectedResult).reason as Error & { params?: string[] };
      expect(thrown).not.toBe(error);
      expect(thrown.message).toBe("insert failed");
      expect(thrown.params).toBeUndefined();
    });

    it("strips the NUL bytes out of its cause", async () => {
      const error = new Error("insert failed", { cause: new Error("params: \u0000") });
      const { service, pgBoss } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(error))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      const thrown = (result as PromiseRejectedResult).reason as Error;
      expect(thrown).not.toBe(error);
      expect(thrown.message).toBe("insert failed");
      expect((thrown.cause as Error).message).toBe("params:  ");
    });

    it("strips the NUL bytes out of a rejected string", async () => {
      const { service, pgBoss } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue("cmd=tr '\u0000' ' '"))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      expect((result as PromiseRejectedResult).reason).toBe("cmd=tr ' ' ' '");
    });

    it("describes a rejected object whose field carries a NUL byte", async () => {
      const { service, pgBoss } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue({ evidence: "x\u0000y" }))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      expect((result as PromiseRejectedResult).reason).toBe('{"evidence":"x\\u0000y"}');
    });

    it("describes a rejected object Postgres could never store as one", async () => {
      const cyclic: Record<string, unknown> = {};
      cyclic.self = cyclic;
      cyclic.evidence = "x\u0000y";
      const { service, pgBoss } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockRejectedValue(cyclic))]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      expect((result as PromiseRejectedResult).reason).toBe("unserializable rejection");
    });

    it("installs the permissions the handler declares for its execution", async () => {
      const { service, pgBoss, executionContextService } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new ReadPaymentMethodTestHandler(vi.fn().mockResolvedValue(undefined))]);
      await service.startWorkers({ concurrency: 1 });

      const ability = installedAbility(executionContextService);
      expect(ability.can("read", "PaymentMethod")).toBe(true);
      expect(ability.can("update", "PaymentMethod")).toBe(false);
    });

    it("installs an ability without rules when the handler declares no permissions", async () => {
      const { service, pgBoss, executionContextService } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockResolvedValue(undefined))]);
      await service.startWorkers({ concurrency: 1 });

      const ability = installedAbility(executionContextService);
      expect(abilityInstallations(executionContextService)).toHaveLength(1);
      expect(ability.rules).toEqual([]);
      expect(ability.can("read", "PaymentMethod")).toBe(false);
    });

    it("declares the permissions from the payload the handler is given", async () => {
      const { service, pgBoss } = setup();
      const handler = new ReadOwnPaymentMethodTestHandler(vi.fn().mockResolvedValue(undefined));
      const requiresPermission = vi.spyOn(handler, "requiresPermission");
      const job = deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([handler]);
      await service.startWorkers({ concurrency: 1 });

      expect(requiresPermission).toHaveBeenCalledWith(job.data);
    });

    it("keeps the conditions the handler declares for the job at hand", async () => {
      const { service, pgBoss, executionContextService } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new ReadOwnPaymentMethodTestHandler(vi.fn().mockResolvedValue(undefined))]);
      await service.startWorkers({ concurrency: 1 });

      const ability = installedAbility(executionContextService);
      expect(ability.can("read", subject("PaymentMethod", { userId: "user-1" }))).toBe(true);
      expect(ability.can("read", subject("PaymentMethod", { userId: "user-2" }))).toBe(false);
    });

    it("runs the handler as the background job user, who has seen no What's New release", async () => {
      const { service, pgBoss, executionContextService } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new TestHandler(vi.fn().mockResolvedValue(undefined))]);
      await service.startWorkers({ concurrency: 1 });

      expect(executionContextService.set).toHaveBeenCalledWith(
        "CURRENT_USER",
        expect.objectContaining({ userId: "system:bg-job-user", whatsNewSeenReleaseIds: [] })
      );
    });

    it("installs the declared permissions before running the handler", async () => {
      const { service, pgBoss, executionContextService } = setup();
      deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });
      const handle = vi.fn(async () => {
        expect(installedAbility(executionContextService).can("read", "PaymentMethod")).toBe(true);
      });

      await service.registerHandlers([new ReadPaymentMethodTestHandler(handle)]);
      await service.startWorkers({ concurrency: 1 });

      expect(handle).toHaveBeenCalledTimes(1);
    });

    it("fails the job when the handler cannot declare its permissions", async () => {
      const error = new Error("Permissions unavailable");
      const { service, pgBoss, logger } = setup();
      const handle = vi.fn().mockResolvedValue(undefined);
      const job = deliverOneJob(pgBoss, { message: "Job 1", userId: "user-1" });

      await service.registerHandlers([new UndeclarablePermissionTestHandler(handle, error)]);
      const [result] = await Promise.allSettled([service.startWorkers({ concurrency: 1 })]);

      expect(result.status).toBe("rejected");
      expect(logger.error).toHaveBeenCalledWith({ event: "JOB_FAILED", jobId: job.id, queue: "test", isFinalAttempt: false, error });
      expect(handle).not.toHaveBeenCalled();
    });

    it("uses default options when none provided", async () => {
      const handleFn = vi.fn().mockResolvedValue(undefined);
      const handler = new TestHandler(handleFn);
      const { service, pgBoss } = setup();
      const job = { id: "1", retryCount: 2, retryLimit: 5, data: { message: "Job 1", userId: "user-1" } };

      vi.spyOn(pgBoss, "work").mockImplementation(async (queueName: string, options: unknown, processFn: WorkWithMetadataHandler<unknown>) => {
        await processFn([job as JobWithMetadata<unknown>]);
        return "work-id";
      });

      await service.registerHandlers([handler]);
      await service.startWorkers();

      expect(pgBoss.work).toHaveBeenCalledTimes(2);
      expect(pgBoss.work).toHaveBeenCalledWith("test", { batchSize: 1, includeMetadata: true }, expect.any(Function));
      expect(handleFn).toHaveBeenCalledTimes(2);
      expect(handleFn).toHaveBeenCalledWith({ message: "Job 1", userId: "user-1" }, { id: job.id, retryCount: 2, retryLimit: 5 });
    });
  });

  describe("setup", () => {
    it("starts PgBoss and sets up error handling", async () => {
      const { service, pgBoss, logger } = setup();

      await service.setup();

      expect(logger.info).toHaveBeenCalledWith({ event: "JOB_QUEUE_STARTING" });
      expect(pgBoss.on).toHaveBeenCalledWith("error", expect.any(Function));
      expect(pgBoss.start).toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({ event: "JOB_QUEUE_STARTED" });
    });

    it("logs an error pg-boss raised outside a worker loop under JOB_QUEUE_ERROR", async () => {
      const { service, pgBoss, logger } = setup();
      const poolError = new Error("Connection terminated unexpectedly");

      await service.setup();
      errorHandlerRegisteredOn(pgBoss)(poolError);

      expect(logger.error).toHaveBeenCalledWith({ event: "JOB_QUEUE_ERROR", error: poolError });
    });

    it("logs an error that escaped a worker loop under JOB_QUEUE_WORKER_ERROR with its queue and worker", async () => {
      const { service, pgBoss, logger } = setup();
      const workerError = Object.assign(new Error("write refused (Queue: test, Worker: worker-1)"), { queue: "test", worker: "worker-1" });

      await service.setup();
      errorHandlerRegisteredOn(pgBoss)(workerError);

      expect(logger.error).toHaveBeenCalledWith({ event: "JOB_QUEUE_WORKER_ERROR", queue: "test", worker: "worker-1", error: workerError });
    });
  });

  describe("dispose", () => {
    it("stops PgBoss", async () => {
      const { service, pgBoss } = setup();

      await service.dispose();

      expect(pgBoss.stop).toHaveBeenCalled();
    });
  });

  describe("ping", () => {
    it("pings PgBoss", async () => {
      const { service, pgBoss } = setup();
      vi.spyOn(pgBoss, "getDb").mockReturnValue({ executeSql: vi.fn().mockResolvedValue(undefined) });
      await service.ping();

      expect(pgBoss.getDb().executeSql).toHaveBeenCalledWith("SELECT 1", []);
    });
  });

  it("creates the logger with the service context", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: JobQueueService.name });
  });

  it("obliges every handler to declare the permissions its execution needs", () => {
    expectTypeOf<JobHandler<TestJob>["requiresPermission"]>().toBeFunction();
  });

  function errorHandlerRegisteredOn(pgBoss: PgBoss): (error: Error) => void {
    const registration = vi.mocked(pgBoss.on).mock.calls.find(([event]) => event === "error");
    if (!registration) throw new Error("setup() registered no pg-boss error handler");
    return registration[1] as (error: Error) => void;
  }

  function setup(input?: { pgBoss?: PgBoss; postgresDbUri?: string; queues?: QueueResult[] }) {
    const span = mock<Span>();
    vi.spyOn(trace, "getTracer").mockReturnValue(mock<Tracer>({ startSpan: vi.fn().mockReturnValue(span) }));
    const mocks = {
      logger: mock<ReturnType<CreateLogger>>(),
      coreConfig: mock<CoreConfigService>({
        get: vi.fn().mockReturnValue(input?.postgresDbUri ?? "postgresql://localhost:5432/test")
      }),
      pgBoss:
        input?.pgBoss ??
        mockDeep<PgBoss>({
          createQueue: vi.fn().mockResolvedValue(undefined),
          updateQueue: vi.fn().mockResolvedValue(undefined),
          getQueues: vi.fn().mockResolvedValue(input?.queues ?? []),
          send: vi.fn().mockResolvedValue("job-id"),
          work: vi.fn().mockResolvedValue(undefined),
          start: vi.fn().mockResolvedValue(undefined),
          stop: vi.fn().mockResolvedValue(undefined),
          cancel: vi.fn().mockResolvedValue(undefined),
          on: vi.fn().mockReturnValue(undefined),
          getDb: vi.fn().mockReturnValue({ executeSql: vi.fn().mockResolvedValue(undefined) })
        }),
      executionContextService: mock<ExecutionContextService>({
        set: vi.fn().mockResolvedValue(undefined),
        runWithContext: vi.fn(async (cb: () => Promise<unknown>) => await cb()) as ExecutionContextService["runWithContext"]
      }),
      txService: mock<TxService>()
    };

    const createLogger = vi.fn<CreateLogger>(() => mocks.logger);

    const service = new JobQueueService(
      createLogger,
      mocks.coreConfig,
      mocks.executionContextService,
      mocks.txService,
      input && Object.hasOwn(input, "pgBoss") ? input?.pgBoss : mocks.pgBoss
    );

    return { service, createLogger, span, ...mocks };
  }

  class TestJob implements Job {
    static readonly [JOB_NAME] = "test";
    readonly name = TestJob[JOB_NAME];
    readonly version = 1;

    constructor(
      public readonly data: {
        message: string;
        userId: string;
      }
    ) {}
  }

  class GroupedTestJob extends TestJob {
    get group(): string {
      return this.data.userId;
    }
  }

  class TestHandler implements JobHandler<TestJob> {
    readonly accepts = TestJob;
    constructor(public readonly handle: JobHandler<TestJob>["handle"]) {}

    requiresPermission(): JobPermissions {
      return [];
    }
  }

  class GroupLimitedTestHandler extends TestHandler {
    readonly groupConcurrency = 1;
  }

  class SingletonTestHandler implements JobHandler<TestJob> {
    readonly accepts = TestJob;
    readonly policy = "singleton" as const;
    constructor(public readonly handle: JobHandler<TestJob>["handle"]) {}

    requiresPermission(): JobPermissions {
      return [];
    }
  }

  class ReadPaymentMethodTestHandler implements JobHandler<TestJob> {
    readonly accepts = TestJob;
    constructor(public readonly handle: JobHandler<TestJob>["handle"]) {}

    requiresPermission(): JobPermissions {
      return [{ action: "read", subject: "PaymentMethod" }];
    }
  }

  class ReadOwnPaymentMethodTestHandler implements JobHandler<TestJob> {
    readonly accepts = TestJob;
    constructor(public readonly handle: JobHandler<TestJob>["handle"]) {}

    requiresPermission(payload: JobPayload<TestJob>): JobPermissions {
      return [{ action: "read", subject: "PaymentMethod", conditions: { userId: payload.userId } }];
    }
  }

  class UndeclarablePermissionTestHandler implements JobHandler<TestJob> {
    readonly accepts = TestJob;
    constructor(
      public readonly handle: JobHandler<TestJob>["handle"],
      private readonly error: Error
    ) {}

    requiresPermission(): JobPermissions {
      throw this.error;
    }
  }

  class AnotherTestJob implements Job {
    static readonly [JOB_NAME] = "another";
    readonly name = AnotherTestJob[JOB_NAME];
    readonly version = 1;

    constructor(public readonly data: { type: string }) {}
  }

  class AnotherTestHandler implements JobHandler<AnotherTestJob> {
    readonly accepts = AnotherTestJob;
    constructor(public readonly handle: JobHandler<AnotherTestJob>["handle"]) {}

    requiresPermission(): JobPermissions {
      return [];
    }
  }

  function failedDeploymentInsert() {
    const driverError = Object.assign(new Error('null value in column "name" of relation "deployment_settings" violates not-null constraint'), {
      name: "PostgresError",
      code: "23502",
      detail: "Failing row contains (42, sealed-token)"
    });
    return new DrizzleQueryError(DEPLOYMENT_INSERT, [42, "sealed-token"], driverError);
  }

  function failedSignerRequest() {
    const config = {
      url: "https://tx-signer.test/v1/tx",
      method: "post",
      headers: new AxiosHeaders({ "x-api-key": "signer-key" }),
      data: '{"manifest":"sealed-secret"}'
    };
    const response = { status: 503, statusText: "Service Unavailable", headers: {}, config, data: { message: "bad status on response: 503" } };

    return new AxiosError("Request failed with status code 503", "ERR_BAD_RESPONSE", config, {}, response);
  }

  function deliverOneJob(pgBoss: PgBoss, data: Record<string, unknown>) {
    const job = { id: "1", retryCount: 0, retryLimit: 5, data };
    vi.spyOn(pgBoss, "work").mockImplementation(async (queueName: string, options: unknown, processFn: WorkWithMetadataHandler<unknown>) => {
      await processFn([job as JobWithMetadata<unknown>]);
      return "work-id";
    });

    return job;
  }

  function abilityInstallations(executionContextService: MockProxy<ExecutionContextService>) {
    return vi.mocked(executionContextService.set).mock.calls.filter(([key]) => key === "ABILITY");
  }

  function installedAbility(executionContextService: MockProxy<ExecutionContextService>) {
    const [installation] = abilityInstallations(executionContextService);

    return installation[1] as MongoAbility;
  }

  function liveQueue(overrides?: Partial<QueueResult>) {
    return mock<QueueResult>({
      name: TestJob[JOB_NAME],
      policy: "standard",
      partition: false,
      retryLimit: 5,
      retryBackoff: true,
      retryDelay: 30,
      retryDelayMax: 5 * 60,
      ...overrides
    });
  }
});
