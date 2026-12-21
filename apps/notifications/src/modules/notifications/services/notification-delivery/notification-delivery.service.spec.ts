import type { MockProxy } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { Test } from "@nestjs/testing";
import { describe, expect, it, onTestFinished, vi } from "bun:test";

import { LoggerService } from "@src/common/services/logger/logger.service";
import { NotificationDeliveryRepository } from "../../repositories/notification-delivery/notification-delivery.repository";
import { NotificationDeliveryService } from "./notification-delivery.service";

import { MockProvider } from "@test/mocks/provider.mock";

describe(NotificationDeliveryService.name, () => {
  it("sets the logger context", async () => {
    const { loggerService } = await setup();

    expect(loggerService.setContext).toHaveBeenCalledWith(NotificationDeliveryService.name);
  });

  describe("deliverOnce", () => {
    it("delivers a notification it claimed and records it as sent", async () => {
      const { service, repository, delivery, deliver, now } = await setup();

      expect(await service.deliverOnce(delivery, deliver)).toBe("delivered");

      const claim = { ...delivery, claimedAt: now };
      expect(repository.claim).toHaveBeenCalledWith(claim, {
        expiredBefore: new Date("2026-11-27T12:00:00.000Z"),
        abandonedBefore: new Date("2026-11-28T11:58:00.000Z")
      });
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(repository.markSent).toHaveBeenCalledWith(claim, now);
      expect(repository.release).not.toHaveBeenCalled();
    });

    it("records the notification as sent only after it was delivered", async () => {
      const { service, repository, delivery, deliver } = await setup();

      await service.deliverOnce(delivery, deliver);

      expect(deliver.mock.invocationCallOrder[0]).toBeLessThan(repository.markSent.mock.invocationCallOrder[0]);
    });

    it("clears the expired deliveries before claiming", async () => {
      const { service, repository, delivery, deliver } = await setup();

      await service.deliverOnce(delivery, deliver);

      expect(repository.deleteClaimedBefore).toHaveBeenCalledWith(new Date("2026-11-27T12:00:00.000Z"));
      expect(repository.deleteClaimedBefore.mock.invocationCallOrder[0]).toBeLessThan(repository.claim.mock.invocationCallOrder[0]);
    });

    it("starts its claim once the expired deliveries are cleared, so a slow clearing eats none of the claim's time", async () => {
      const { service, repository, delivery, deliver } = await setup();
      const clearedAt = new Date("2026-11-28T12:03:00.000Z");
      repository.deleteClaimedBefore.mockImplementation(async () => {
        vi.setSystemTime(clearedAt);
      });

      await service.deliverOnce(delivery, deliver);

      expect(repository.claim).toHaveBeenCalledWith(
        { ...delivery, claimedAt: clearedAt },
        { expiredBefore: new Date("2026-11-27T12:03:00.000Z"), abandonedBefore: new Date("2026-11-28T12:01:00.000Z") }
      );
    });

    it("delivers nothing when the channel already got the notification", async () => {
      const { service, repository, delivery, deliver } = await setup({ isClaimed: false, isSent: true });

      expect(await service.deliverOnce(delivery, deliver)).toBe("already_delivered");

      expect(repository.isSent).toHaveBeenCalledWith(expect.objectContaining(delivery));
      expect(deliver).not.toHaveBeenCalled();
      expect(repository.markSent).not.toHaveBeenCalled();
    });

    it("delivers nothing while another attempt holds the notification", async () => {
      const { service, repository, delivery, deliver } = await setup({ isClaimed: false, isSent: false });

      expect(await service.deliverOnce(delivery, deliver)).toBe("in_flight");

      expect(deliver).not.toHaveBeenCalled();
      expect(repository.markSent).not.toHaveBeenCalled();
    });

    it("releases its claim and fails with the delivery's own error when the delivery fails", async () => {
      const { service, repository, delivery, deliver, now } = await setup();
      const error = new Error("SendGrid answered 503");
      deliver.mockRejectedValue(error);

      await expect(service.deliverOnce(delivery, deliver)).rejects.toBe(error);

      expect(repository.release).toHaveBeenCalledWith({ ...delivery, claimedAt: now });
      expect(repository.markSent).not.toHaveBeenCalled();
    });

    it("still fails with the delivery's own error when releasing the claim fails too, and logs the failed release", async () => {
      const { service, repository, loggerService, delivery, deliver } = await setup();
      const error = new Error("SendGrid answered 503");
      const releaseError = new Error("connection terminated");
      deliver.mockRejectedValue(error);
      repository.release.mockRejectedValue(releaseError);

      await expect(service.deliverOnce(delivery, deliver)).rejects.toBe(error);

      expect(loggerService.warn).toHaveBeenCalledWith({ event: "NOTIFICATION_DELIVERY_RELEASE_FAILED", ...delivery, error: releaseError });
    });

    it("answers delivered and keeps its claim when recording the delivered notification fails, so the job is not retried into a second email", async () => {
      const { service, repository, loggerService, delivery, deliver } = await setup();
      const markSentError = new Error("connection terminated");
      repository.markSent.mockRejectedValue(markSentError);

      expect(await service.deliverOnce(delivery, deliver)).toBe("delivered");

      expect(deliver).toHaveBeenCalledTimes(1);
      expect(repository.release).not.toHaveBeenCalled();
      expect(loggerService.warn).toHaveBeenCalledWith({ event: "NOTIFICATION_DELIVERY_MARK_SENT_FAILED", ...delivery, error: markSentError });
    });

    it("always delivers a notification without an id and keeps no record of it", async () => {
      const { service, repository, delivery, deliver } = await setup();

      expect(await service.deliverOnce({ notificationChannelId: delivery.notificationChannelId }, deliver)).toBe("delivered");

      expect(deliver).toHaveBeenCalledTimes(1);
      expect(repository.deleteClaimedBefore).not.toHaveBeenCalled();
      expect(repository.claim).not.toHaveBeenCalled();
      expect(repository.markSent).not.toHaveBeenCalled();
    });
  });

  async function setup(input: { isClaimed?: boolean; isSent?: boolean } = {}) {
    const now = new Date("2026-11-28T12:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"], now });
    onTestFinished(() => {
      vi.useRealTimers();
    });

    const module = await Test.createTestingModule({
      providers: [NotificationDeliveryService, MockProvider(NotificationDeliveryRepository), MockProvider(LoggerService)]
    }).compile();
    const repository = module.get<MockProxy<NotificationDeliveryRepository>>(NotificationDeliveryRepository);
    repository.claim.mockResolvedValue(input.isClaimed ?? true);
    repository.isSent.mockResolvedValue(input.isSent ?? false);

    return {
      service: module.get(NotificationDeliveryService),
      repository,
      loggerService: module.get<MockProxy<LoggerService>>(LoggerService),
      delivery: { notificationChannelId: faker.string.uuid(), notificationId: `creditsRunningLow.${faker.string.uuid()}` },
      deliver: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      now
    };
  }
});
