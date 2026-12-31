import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CreateLogger } from "@src/core";
import type { UserSignInRepository } from "@src/user/repositories/user-sign-in/user-sign-in.repository";
import type { UserConfigService } from "@src/user/services/user-config/user-config.service";
import { PurgeExpiredSignInsHandler } from "./purge-expired-sign-ins.handler";

import { mockConfigService } from "@test/mocks/config-service.mock";

describe(PurgeExpiredSignInsHandler.name, () => {
  it("deletes sign-ins older than the configured retention in batches until a batch comes back short", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-28T09:30:00.000Z"), toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { handler, userSignInRepository, logger, createLogger } = setup({ retentionDays: 10, deletedPerBatch: [1000, 1000, 999] });

    await handler.handle();

    expect(userSignInRepository.deleteOfActiveAccountsCreatedBefore.mock.calls).toEqual([
      [new Date("2026-12-18T09:30:00.000Z"), 1000],
      [new Date("2026-12-18T09:30:00.000Z"), 1000],
      [new Date("2026-12-18T09:30:00.000Z"), 1000]
    ]);
    expect(createLogger).toHaveBeenCalledWith({ context: PurgeExpiredSignInsHandler.name });
    expect(logger.info).toHaveBeenCalledWith({ event: "EXPIRED_SIGN_INS_PURGED", createdBefore: "2026-12-18T09:30:00.000Z", purged: 2999 });
  });

  it("keeps one waiting purge for every account and needs no user's permission", () => {
    const { handler } = setup({ deletedPerBatch: [] });

    expect(handler.policy).toBe("short");
    expect(handler.requiresPermission()).toEqual([]);
  });

  function setup(input: { deletedPerBatch: number[]; retentionDays?: number }) {
    const userSignInRepository = mock<UserSignInRepository>();
    input.deletedPerBatch.forEach(deleted => userSignInRepository.deleteOfActiveAccountsCreatedBefore.mockResolvedValueOnce(deleted));
    const config = mockConfigService<UserConfigService>({ SIGN_IN_HISTORY_RETENTION_DAYS: input.retentionDays ?? 30 });
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const handler = new PurgeExpiredSignInsHandler(userSignInRepository, config, createLogger);

    return { handler, userSignInRepository, logger, createLogger };
  }
});
