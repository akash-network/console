import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";

import type { CreateLogger } from "@src/core";
import { blockEmailDomainOfTerminatedAccountKeyFor } from "@src/workload-abuse/events/block-email-domain-of-terminated-account";
import type { EmailDomainBlockService } from "@src/workload-abuse/services/email-domain-block/email-domain-block.service";
import type { WorkloadAbuseInstrumentationService } from "@src/workload-abuse/services/workload-abuse-instrumentation/workload-abuse-instrumentation.service";
import { BlockEmailDomainOfTerminatedAccountHandler } from "./block-email-domain-of-terminated-account.handler";

describe(BlockEmailDomainOfTerminatedAccountHandler.name, () => {
  it("keys the block by user, so terminating an account twice shares one pending evaluation", () => {
    expect(blockEmailDomainOfTerminatedAccountKeyFor("user-7")).toBe("blockEmailDomainOfTerminatedAccount.user-7");
  });

  it("blocks the terminated user's domain", async () => {
    const { handler, payload, emailDomainBlockService } = setup();

    await handler.handle(payload);

    expect(emailDomainBlockService.blockDomainOfTerminatedAccount).toHaveBeenCalledWith(payload.userId);
  });

  it("records a failure and rethrows it, so the queue retries the block", async () => {
    const { handler, payload, emailDomainBlockService, instrumentation, logger } = setup();
    const error = new Error("connection terminated");
    emailDomainBlockService.blockDomainOfTerminatedAccount.mockRejectedValue(error);

    await expect(handler.handle(payload)).rejects.toThrow("connection terminated");

    expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("failed");
    expect(logger.error).toHaveBeenCalledWith({ event: "EMAIL_DOMAIN_AUTO_BLOCK_FAILED", trigger: "account_terminated", userId: payload.userId, error });
  });

  it("declares no permissions for its execution", () => {
    const { handler } = setup();

    expect(handler.requiresPermission()).toEqual([]);
  });

  it("names its logger after itself", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: BlockEmailDomainOfTerminatedAccountHandler.name });
  });

  function setup() {
    const payload = { userId: faker.string.uuid(), version: 1 as const };
    const emailDomainBlockService = mock<EmailDomainBlockService>();
    const instrumentation = mock<WorkloadAbuseInstrumentationService>();
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const handler = new BlockEmailDomainOfTerminatedAccountHandler(emailDomainBlockService, instrumentation, createLogger);

    return { handler, payload, emailDomainBlockService, instrumentation, logger, createLogger };
  }
});
