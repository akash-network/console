import { faker } from "@faker-js/faker";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import type { UserSignInRepository } from "@src/user/repositories/user-sign-in/user-sign-in.repository";
import { PurgeExpiredSignIns } from "@src/user/services/purge-expired-sign-ins/purge-expired-sign-ins.job";
import { SignInHistoryService } from "./sign-in-history.service";

describe(SignInHistoryService.name, () => {
  it("stores where the user signed in from and queues the next purge a day ahead", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-28T09:30:00.000Z"), toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { service, userSignInRepository, jobQueueService, createLogger } = setup();
    const userId = faker.string.uuid();
    const ip = faker.internet.ip();

    await service.record({ userId, ip, location: { countryCode: "FR", regionCode: "IDF" } });

    expect(createLogger).toHaveBeenCalledWith({ context: SignInHistoryService.name });
    expect(userSignInRepository.create).toHaveBeenCalledWith({ userId, ip, countryCode: "FR", regionCode: "IDF" });
    expect(jobQueueService.enqueue).toHaveBeenCalledWith(expect.any(PurgeExpiredSignIns), {
      singletonKey: "purgeExpiredSignIns",
      startAfter: "2026-12-29T09:30:00.000Z",
      retryLimit: 5,
      retryBackoff: true,
      retryDelay: 60,
      retryDelayMax: 3600
    });
  });

  it("stores the sign-in without a location when none is known", async () => {
    const { service, userSignInRepository } = setup();
    const userId = faker.string.uuid();

    await service.record({ userId, ip: undefined, location: undefined });

    expect(userSignInRepository.create).toHaveBeenCalledWith({ userId, ip: undefined, countryCode: undefined, regionCode: undefined });
  });

  it("logs a failed write and still queues the purge", async () => {
    const { service, userSignInRepository, jobQueueService, logger } = setup();
    const error = new Error("write failed");
    const userId = faker.string.uuid();
    userSignInRepository.create.mockRejectedValue(error);

    await expect(service.record({ userId, ip: faker.internet.ip(), location: undefined })).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith({ event: "SIGN_IN_RECORD_FAILED", userId, error });
    expect(jobQueueService.enqueue).toHaveBeenCalledTimes(1);
  });

  it("logs a purge that could not be queued", async () => {
    const { service, jobQueueService, logger } = setup();
    const error = new Error("queue is down");
    jobQueueService.enqueue.mockRejectedValue(error);

    await expect(service.record({ userId: faker.string.uuid(), ip: faker.internet.ip(), location: undefined })).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith({ event: "SIGN_IN_PURGE_QUEUE_FAILED", error });
  });

  function setup() {
    const userSignInRepository = mock<UserSignInRepository>();
    const jobQueueService = mock<JobQueueService>();
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const service = new SignInHistoryService(userSignInRepository, jobQueueService, createLogger);

    return { service, userSignInRepository, jobQueueService, logger, createLogger };
  }
});
