import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";

import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { JobPayload } from "@src/core/services/job-queue/job-queue.service";
import type { NotificationDataResolverService } from "@src/notifications/services/notification-data-resolver/notification-data-resolver.service";
import type { UserRepository } from "@src/user/repositories";
import type { NotificationService } from "../notification/notification.service";
import { afterTrialEndsNotification } from "../notification-templates/after-trial-ends-notification";
import { beforeTrialEndsNotification } from "../notification-templates/before-trial-ends-notification";
import { startTrialNotification } from "../notification-templates/start-trial-notification";
import { trialEndedNotification } from "../notification-templates/trial-ended-notification";
import type { NotificationJob } from "./notification.handler";
import { NotificationHandler } from "./notification.handler";

import { createUser } from "@test/seeders/user.seeder";

describe(NotificationHandler.name, () => {
  it("logs error and returns early for unknown notification template", async () => {
    const { handler, logger, notificationService } = setup();

    await handler.handle({
      template: "unknownTemplate",
      userId: "user-123",
      version: 1
    } as unknown as JobPayload<NotificationJob>);

    expect(logger.error).toHaveBeenCalledWith({
      event: "UNKNOWN_NOTIFICATION_TYPE",
      type: "unknownTemplate"
    });
    expect(notificationService.createNotification).not.toHaveBeenCalled();
  });

  it("logs warning and returns early when user is not found", async () => {
    const { handler, userRepository, logger, notificationService } = setup({
      findUserById: vi.fn().mockResolvedValue(null)
    });

    await handler.handle({
      template: "trialEnded",
      userId: "non-existent-user",
      vars: {
        paymentLink: faker.internet.url(),
        firstPurchaseBonus: "$resolved"
      },
      version: 1
    });

    expect(userRepository.findById).toHaveBeenCalledWith("non-existent-user");
    expect(logger.warn).toHaveBeenCalledWith({
      event: "NOTIFICATION_SEND_FAILED",
      userId: "non-existent-user",
      reason: "User or email not found"
    });
    expect(notificationService.createNotification).not.toHaveBeenCalled();
  });

  it("logs warning and returns early when user has no email", async () => {
    const user = createUser({
      id: "user-123",
      email: null
    });

    const { handler, userRepository, logger, notificationService } = setup({
      findUserById: vi.fn().mockResolvedValue(user)
    });

    await handler.handle({
      template: "trialEnded",
      userId: user.id,
      vars: {
        paymentLink: faker.internet.url(),
        firstPurchaseBonus: "$resolved"
      },
      version: 1
    });

    expect(userRepository.findById).toHaveBeenCalledWith(user.id);
    expect(logger.warn).toHaveBeenCalledWith({
      event: "NOTIFICATION_SEND_FAILED",
      userId: user.id,
      reason: "User or email not found"
    });
    expect(notificationService.createNotification).not.toHaveBeenCalled();
  });

  it("returns early when conditions are not met", async () => {
    const user = createUser({
      id: "user-123",
      email: "user@example.com",
      trial: false
    });

    const { handler, userRepository, notificationService } = setup({
      findUserById: vi.fn().mockResolvedValue(user)
    });

    await handler.handle({
      template: "trialEnded",
      userId: user.id,
      vars: {
        paymentLink: faker.internet.url(),
        firstPurchaseBonus: "$resolved"
      },
      conditions: { trial: true }, // User doesn't have trial: true
      version: 1
    });

    expect(userRepository.findById).toHaveBeenCalledWith(user.id);
    expect(notificationService.createNotification).not.toHaveBeenCalled();
  });

  it("creates notification when conditions are met", async () => {
    const user = createUser({
      id: "user-123",
      email: "user@example.com",
      trial: true
    });

    const bonusOffer = { bonusPercent: 10, minPurchaseUsd: 100, maxBonusUsd: 100 };
    const { handler, userRepository, notificationService } = setup({
      findUserById: vi.fn().mockResolvedValue(user),
      resolveVars: vi.fn().mockImplementation(async (_user, vars) => ({ ...vars, firstPurchaseBonus: bonusOffer }))
    });
    const paymentLink = faker.internet.url();

    await handler.handle({
      template: "trialEnded",
      userId: user.id,
      vars: { paymentLink, firstPurchaseBonus: "$resolved" },
      conditions: { trial: true },
      version: 1
    });

    expect(userRepository.findById).toHaveBeenCalledWith(user.id);
    expect(notificationService.createNotification).toHaveBeenCalledWith(trialEndedNotification(user, { paymentLink, firstPurchaseBonus: bonusOffer }));
  });

  it("creates notification when no conditions are provided", async () => {
    const user = createUser({
      id: "user-123",
      email: "user@example.com"
    });

    const { handler, userRepository, notificationService } = setup({
      findUserById: vi.fn().mockResolvedValue(user)
    });

    await handler.handle({
      template: "startTrial",
      userId: user.id,
      version: 1,
      vars: {
        trialEndsAt: "2023-11-13T12:00:00Z",
        deploymentLifetimeInHours: 24
      }
    });

    expect(userRepository.findById).toHaveBeenCalledWith(user.id);
    expect(notificationService.createNotification).toHaveBeenCalledWith(
      startTrialNotification(user, {
        trialEndsAt: "2023-11-13T12:00:00Z",
        deploymentLifetimeInHours: 24
      })
    );
  });

  it("creates beforeTrialEnds notification with correct days calculation", async () => {
    const createdDate = new Date("2023-10-01T12:00:00Z");
    const currentDate = new Date("2023-10-15T12:00:00Z");

    vi.useFakeTimers({ now: currentDate });

    const user = createUser({
      id: "user-123",
      email: "user@example.com",
      createdAt: createdDate,
      trial: true
    });
    const bonusOffer = { bonusPercent: 10, minPurchaseUsd: 100, maxBonusUsd: 100 };
    const resolvedVars = {
      remainingCredits: faker.number.int({ min: 1000, max: 10000 }),
      activeDeployments: faker.number.int({ min: 0, max: 10 }),
      firstPurchaseBonus: bonusOffer
    };
    const resolveVars = vi.fn().mockImplementation(async (user, vars) => ({
      ...vars,
      ...resolvedVars
    }));

    const { handler, userRepository, notificationService } = setup({
      findUserById: vi.fn().mockResolvedValue(user),
      resolveVars
    });

    const trialEndsAt = "2023-10-15T12:00:00Z";
    const paymentLink = faker.internet.url();
    await handler.handle({
      template: "beforeTrialEnds",
      userId: user.id,
      vars: { trialEndsAt, paymentLink, remainingCredits: "$resolved", activeDeployments: "$resolved", firstPurchaseBonus: "$resolved" },
      conditions: { trial: true },
      version: 1
    });

    expect(userRepository.findById).toHaveBeenCalledWith(user.id);
    expect(notificationService.createNotification).toHaveBeenCalledWith(beforeTrialEndsNotification(user, { trialEndsAt, paymentLink, ...resolvedVars }));

    vi.useRealTimers();
  });

  it("creates afterTrialEnds notification", async () => {
    const user = createUser({
      id: "user-123",
      email: "user@example.com",
      trial: true
    });

    const bonusOffer = { bonusPercent: 10, minPurchaseUsd: 100, maxBonusUsd: 100 };
    const { handler, userRepository, notificationService } = setup({
      findUserById: vi.fn().mockResolvedValue(user),
      resolveVars: vi.fn().mockImplementation(async (_user, vars) => ({ ...vars, firstPurchaseBonus: bonusOffer }))
    });

    const paymentLink = "https://example.com/billing?openPayment=true";
    await handler.handle({
      template: "afterTrialEnds",
      userId: user.id,
      conditions: { trial: true },
      vars: { paymentLink, firstPurchaseBonus: "$resolved" },
      version: 1
    });

    expect(userRepository.findById).toHaveBeenCalledWith(user.id);
    expect(notificationService.createNotification).toHaveBeenCalledWith(afterTrialEndsNotification(user, { paymentLink, firstPurchaseBonus: bonusOffer }));
  });

  it("handles complex conditions with multiple properties", async () => {
    const user = createUser({
      id: "user-123",
      email: "user@example.com",
      trial: true,
      emailVerified: true
    });

    const bonusOffer = { bonusPercent: 10, minPurchaseUsd: 100, maxBonusUsd: 100 };
    const { handler, userRepository, notificationService } = setup({
      findUserById: vi.fn().mockResolvedValue(user),
      resolveVars: vi.fn().mockImplementation(async (_user, vars) => ({ ...vars, firstPurchaseBonus: bonusOffer }))
    });

    const paymentLink = faker.internet.url();

    await handler.handle({
      template: "trialEnded",
      userId: user.id,
      vars: { paymentLink, firstPurchaseBonus: "$resolved" },
      conditions: {
        trial: true,
        emailVerified: true
      },
      version: 1
    });

    expect(userRepository.findById).toHaveBeenCalledWith(user.id);
    expect(notificationService.createNotification).toHaveBeenCalledWith(trialEndedNotification(user, { paymentLink, firstPurchaseBonus: bonusOffer }));
  });

  it("returns early when complex conditions are not met", async () => {
    const user = createUser({
      id: "user-123",
      email: "user@example.com",
      trial: true,
      emailVerified: false // This doesn't match the condition
    });

    const { handler, userRepository, notificationService } = setup({
      findUserById: vi.fn().mockResolvedValue(user)
    });

    await handler.handle({
      template: "trialEnded",
      userId: user.id,
      vars: {
        paymentLink: faker.internet.url(),
        firstPurchaseBonus: "$resolved"
      },
      conditions: {
        trial: true,
        emailVerified: true
      },
      version: 1
    });

    expect(userRepository.findById).toHaveBeenCalledWith(user.id);
    expect(notificationService.createNotification).not.toHaveBeenCalled();
  });

  it("creates the logger with the service context", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: NotificationHandler.name });
  });

  it("declares no permissions for its execution", () => {
    const { handler } = setup();

    expect(handler.requiresPermission()).toEqual([]);
  });

  function setup(input?: {
    findUserById?: UserRepository["findById"];
    createNotification?: NotificationService["createNotification"];
    resolveVars?: NotificationDataResolverService["resolve"];
  }) {
    const mocks = {
      notificationService: mock<NotificationService>({
        createNotification: input?.createNotification ?? vi.fn().mockResolvedValue(undefined)
      }),
      userRepository: mock<UserRepository>({
        findById: input?.findUserById ?? vi.fn()
      }),
      notificationDataResolverService: mock<NotificationDataResolverService>({
        resolve: input?.resolveVars ?? vi.fn().mockImplementation(async (user, vars) => vars)
      }),
      logger: mock<ReturnType<CreateLogger>>()
    };

    const createLogger = vi.fn<CreateLogger>(() => mocks.logger);

    const handler = new NotificationHandler(mocks.notificationService, createLogger, mocks.userRepository, mocks.notificationDataResolverService);

    return { handler, createLogger, ...mocks };
  }
});
