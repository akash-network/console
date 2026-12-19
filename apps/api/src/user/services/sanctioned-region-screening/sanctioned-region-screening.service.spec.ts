import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CreateLogger, JobQueueService, TxService } from "@src/core";
import type { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { AppContext } from "@src/core/types/app-context";
import type { AccountStatus } from "@src/user/lib/account-status/account-status";
import type { SanctionedRegionAccess } from "@src/user/model-schemas/account-status-event/account-status-event.schema";
import type { AccountStatusEventOutput } from "@src/user/repositories/account-status-event/account-status-event.repository";
import type { AccountStatusService } from "@src/user/services/account-status/account-status.service";
import { AlertSanctionedRegionAccess } from "@src/user/services/sanctioned-region-alert/sanctioned-region-alert.job";
import type { UserConfigService } from "@src/user/services/user-config/user-config.service";
import { SanctionedRegionScreeningService } from "./sanctioned-region-screening.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createUser } from "@test/seeders/user.seeder";

describe(SanctionedRegionScreeningService.name, () => {
  it("suspends an active account signing in from a sanctioned country, closes its deployments and alerts in the same transaction", async () => {
    const { service, user, ip, accountStatusService, jobQueueService, logger, calls } = setup({ countryCode: "IR" });

    const result = await service.screen(user, "sign_in");

    const access: SanctionedRegionAccess = { ip, countryCode: "IR", regionCode: null, matchedCode: "IR", checkpoint: "sign_in" };
    expect(result).toEqual({ ...user, accountStatus: "suspended" });
    expect(calls).toEqual(["tx:begin", "suspend", "enqueue", "tx:commit"]);
    expect(accountStatusService.suspendAsSystem).toHaveBeenCalledWith({
      userId: user.id,
      userReason: "Your account is under review.",
      internalNote: `Suspended automatically at sign-in from sanctioned region IR (IP ${ip}). Hold refunds until cleared.`,
      options: { closeDeployments: true, sanctionedRegionAccess: access }
    });
    expect(jobQueueService.enqueue).toHaveBeenCalledWith(
      new AlertSanctionedRegionAccess({ userId: user.id, access, outcome: "suspended", detectedAt: expect.any(String) }),
      { singletonKey: `alertSanctionedRegionAccess.${user.id}`, retryLimit: 5, retryBackoff: true, retryDelay: 30 }
    );
    expect(logger.warn).toHaveBeenCalledWith({
      event: "SANCTIONED_REGION_ACCESS_DETECTED",
      userId: user.id,
      mode: "enforce",
      accountStatus: "active",
      ...access
    });
  });

  it("suspends an account checking out from a sanctioned subdivision of a country that is not sanctioned as a whole", async () => {
    const { service, user, accountStatusService } = setup({ countryCode: "UA", regionCode: "43" });

    const result = await service.screen(user, "checkout");

    expect(result.accountStatus).toBe("suspended");
    expect(accountStatusService.suspendAsSystem).toHaveBeenCalledWith(
      expect.objectContaining({
        internalNote: expect.stringContaining("at checkout from sanctioned region UA-43"),
        options: { closeDeployments: true, sanctionedRegionAccess: expect.objectContaining({ countryCode: "UA", regionCode: "43", matchedCode: "UA-43" }) }
      })
    );
  });

  it("records an unknown ip when the request carries none", async () => {
    const { service, user, accountStatusService } = setup({ countryCode: "KP", ip: "" });

    await service.screen(user, "sign_in");

    expect(accountStatusService.suspendAsSystem).toHaveBeenCalledWith(
      expect.objectContaining({
        internalNote: "Suspended automatically at sign-in from sanctioned region KP (IP unknown). Hold refunds until cleared.",
        options: expect.objectContaining({ sanctionedRegionAccess: expect.objectContaining({ ip: null }) })
      })
    );
  });

  it.each(["suspended", "terminated"] as const)(
    "returns the %s status found under lock without alerting when another request changed it first",
    async accountStatus => {
      const { service, user, accountStatusService, jobQueueService } = setup({ countryCode: "IR" });
      accountStatusService.suspendAsSystem.mockResolvedValue({ accountStatus });

      expect(await service.screen(user, "checkout")).toEqual({ ...user, accountStatus });
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    }
  );

  it("returns the user unchanged without alerting when the account was deleted before it was locked", async () => {
    const { service, user, accountStatusService, jobQueueService } = setup({ countryCode: "IR" });
    accountStatusService.suspendAsSystem.mockResolvedValue(undefined);

    expect(await service.screen(user, "sign_in")).toBe(user);
    expect(jobQueueService.enqueue).not.toHaveBeenCalled();
  });

  it("only alerts, throttled for a day, in report mode", async () => {
    const { service, user, accountStatusService, jobQueueService } = setup({ countryCode: "CU", mode: "report" });

    expect(await service.screen(user, "checkout")).toBe(user);
    expect(accountStatusService.suspendAsSystem).not.toHaveBeenCalled();
    expect(jobQueueService.enqueue).toHaveBeenCalledWith(
      new AlertSanctionedRegionAccess({
        userId: user.id,
        access: expect.objectContaining({ matchedCode: "CU", checkpoint: "checkout" }),
        outcome: "reported",
        detectedAt: expect.any(String)
      }),
      { singletonKey: `alertSanctionedRegionAccess.${user.id}`, singletonSeconds: 86400, retryLimit: 5, retryBackoff: true, retryDelay: 30 }
    );
  });

  it.each(["suspended", "terminated"] as const)("logs but neither suspends nor alerts for a %s account", async accountStatus => {
    const { service, user, accountStatusService, jobQueueService, logger } = setup({ countryCode: "IR", accountStatus });

    expect(await service.screen(user, "sign_in")).toBe(user);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "SANCTIONED_REGION_ACCESS_DETECTED", accountStatus }));
    expect(accountStatusService.suspendAsSystem).not.toHaveBeenCalled();
    expect(jobQueueService.enqueue).not.toHaveBeenCalled();
  });

  it.each([
    ["a country that is not sanctioned", { countryCode: "CA" }],
    ["a subdivision that is not sanctioned", { countryCode: "UA", regionCode: "30" }],
    ["a sanctioned subdivision code under another country", { countryCode: "RU", regionCode: "43" }],
    ["no country", { countryCode: undefined }],
    ["any location while screening is off", { countryCode: "IR", mode: "off" as const }]
  ])("leaves an account alone for %s", async (_, input) => {
    const { service, user, accountStatusService, jobQueueService, logger } = setup(input);

    expect(await service.screen(user, "sign_in")).toBe(user);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(accountStatusService.suspendAsSystem).not.toHaveBeenCalled();
    expect(jobQueueService.enqueue).not.toHaveBeenCalled();
  });

  it("leaves an account alone outside a request", async () => {
    const { service, user, executionContextService, accountStatusService } = setup({ countryCode: "IR" });
    executionContextService.hasContext.mockReturnValue(false);

    expect(await service.screen(user, "checkout")).toBe(user);
    expect(executionContextService.get).not.toHaveBeenCalled();
    expect(accountStatusService.suspendAsSystem).not.toHaveBeenCalled();
  });

  it("leaves an account alone when the request has no http context", async () => {
    const { service, user, executionContextService, accountStatusService } = setup({ countryCode: "IR" });
    executionContextService.get.mockReturnValue(undefined);

    expect(await service.screen(user, "checkout")).toBe(user);
    expect(executionContextService.get).toHaveBeenCalledWith("HTTP_CONTEXT");
    expect(accountStatusService.suspendAsSystem).not.toHaveBeenCalled();
  });

  it("leaves an account alone when the request has no client info", async () => {
    const { service, user, executionContextService, accountStatusService } = setup({ countryCode: "IR" });
    executionContextService.get.mockReturnValue(mock<AppContext>({ var: { clientInfo: undefined } }));

    expect(await service.screen(user, "checkout")).toBe(user);
    expect(accountStatusService.suspendAsSystem).not.toHaveBeenCalled();
  });

  function setup(input: { countryCode?: string; regionCode?: string; ip?: string; mode?: "off" | "report" | "enforce"; accountStatus?: AccountStatus }) {
    const user = createUser({ accountStatus: input.accountStatus ?? "active" });
    const ip = input.ip ?? faker.internet.ipv4();
    const calls: string[] = [];

    const txService = mock<TxService>();
    txService.transaction.mockImplementation(async cb => {
      calls.push("tx:begin");
      const result = await cb();
      calls.push("tx:commit");
      return result;
    });
    const accountStatusService = mock<AccountStatusService>();
    accountStatusService.suspendAsSystem.mockImplementation(async () => {
      calls.push("suspend");
      return { accountStatus: "suspended", event: mock<AccountStatusEventOutput>({ id: faker.string.uuid() }) };
    });
    const jobQueueService = mock<JobQueueService>();
    jobQueueService.enqueue.mockImplementation(async () => {
      calls.push("enqueue");
      return faker.string.uuid();
    });
    const executionContextService = mock<ExecutionContextService>();
    executionContextService.hasContext.mockReturnValue(true);
    executionContextService.get.mockReturnValue(
      mock<AppContext>({
        var: { clientInfo: { ip, userAgent: undefined, fingerprint: undefined, location: { countryCode: input.countryCode, regionCode: input.regionCode } } }
      })
    );
    const config = mockConfigService<UserConfigService>({
      SANCTIONED_REGION_SCREENING_MODE: input.mode ?? "enforce",
      SANCTIONED_COUNTRY_CODES: ["CU", "IR", "KP"],
      SANCTIONED_SUBDIVISION_CODES: ["UA-43", "UA-40", "UA-14", "UA-09"]
    });
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const service = new SanctionedRegionScreeningService(accountStatusService, jobQueueService, txService, executionContextService, config, createLogger);

    return { service, user, ip, calls, accountStatusService, jobQueueService, executionContextService, logger };
  }
});
