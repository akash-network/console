import type { MockProxy } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import type { TestingModule } from "@nestjs/testing";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "bun:test";
import type { Err } from "ts-results";

import { LoggerService } from "@src/common/services/logger/logger.service";
import type { RichError } from "@src/lib/rich-error/rich-error";
import { NotificationCommandDto } from "@src/modules/notifications/dto/NotificationCommand.dto";
import { NotificationChannelRepository } from "@src/modules/notifications/repositories/notification-channel/notification-channel.repository";
import { ActivityFeedService } from "../activity-feed/activity-feed.service";
import { EmailSenderService } from "../email-sender/email-sender.service";
import { type NotificationDeliveryOutcome, NotificationDeliveryService } from "../notification-delivery/notification-delivery.service";
import { NotificationRouterService } from "./notification-router.service";

import { MockProvider } from "@test/mocks/provider.mock";
import { generateNotificationChannel } from "@test/seeders/notification-channel.seeder";
import { generateMock } from "@test/seeders/schema-mock.seeder";

describe(NotificationRouterService.name, () => {
  describe("send", () => {
    it("should send an email", async () => {
      const { service, emailSenderService, notificationChannelRepository } = await setup();

      const notificationCommand = { ...generateMock(NotificationCommandDto.schema), category: "creditsRunningLow", recipient: undefined };
      const notificationChannel = generateNotificationChannel({
        id: notificationCommand.notificationChannelId
      });
      notificationChannelRepository.findById.mockResolvedValue(notificationChannel);
      await service.send(notificationCommand);

      expect(emailSenderService.send).toHaveBeenCalledWith({
        userId: notificationChannel.userId,
        addresses: notificationChannel.config.addresses,
        subject: notificationCommand.payload.summary,
        content: notificationCommand.payload.description,
        actions: notificationCommand.payload.actions,
        code: notificationCommand.payload.code,
        html: notificationCommand.payload.html,
        notificationId: notificationCommand.notificationId,
        category: "creditsRunningLow",
        unsubscribe: notificationCommand.unsubscribe
      });
    });

    it("files the email under the category the notification carries over the type its notification id starts with", async () => {
      const { service, emailSenderService, notificationChannelRepository } = await setup();
      const notificationCommand = { ...createAlertCommand(), category: "leaseClosedAlert", notificationId: "creditsRunningLow.1" };
      notificationChannelRepository.findById.mockResolvedValue(generateNotificationChannel({ id: notificationCommand.notificationChannelId }));

      await service.send(notificationCommand);

      expect(emailSenderService.send).toHaveBeenCalledWith(expect.objectContaining({ category: "leaseClosedAlert" }));
    });

    it("files an email without a category under the type its notification id starts with", async () => {
      const { service, emailSenderService, notificationChannelRepository } = await setup();
      const notificationCommand = { ...createAlertCommand(), notificationId: `apiKeyExpiryReminder.${faker.string.uuid()}.2027-10-18T14:30:00.000Z.30` };
      notificationChannelRepository.findById.mockResolvedValue(generateNotificationChannel({ id: notificationCommand.notificationChannelId }));

      await service.send(notificationCommand);

      expect(emailSenderService.send).toHaveBeenCalledWith(expect.objectContaining({ category: "apiKeyExpiryReminder" }));
    });

    it("files an email under no category when its notification has neither a category nor an id", async () => {
      const { service, emailSenderService, notificationChannelRepository } = await setup();
      const notificationCommand = createAlertCommand();
      notificationChannelRepository.findById.mockResolvedValue(generateNotificationChannel({ id: notificationCommand.notificationChannelId }));

      await service.send(notificationCommand);

      expect(emailSenderService.send).toHaveBeenCalledWith(expect.objectContaining({ category: undefined }));
    });

    it("files an email under a category of 64 letters", async () => {
      const { service, emailSenderService, notificationChannelRepository } = await setup();
      const category = "a".repeat(64);
      const notificationCommand = { ...createAlertCommand(), category };
      notificationChannelRepository.findById.mockResolvedValue(generateNotificationChannel({ id: notificationCommand.notificationChannelId }));

      await service.send(notificationCommand);

      expect(emailSenderService.send).toHaveBeenCalledWith(expect.objectContaining({ category }));
    });

    it.each([
      { category: "" },
      { category: "credits running low" },
      { category: " creditsRunningLow" },
      { category: "creditsRunningLow1" },
      { category: "créditos" },
      { category: "a".repeat(65) },
      { notificationId: "créditos.1" }
    ])("files an email under no category rather than one SendGrid could refuse: %o", async fields => {
      const { service, emailSenderService, notificationChannelRepository } = await setup();
      const notificationCommand = { ...createAlertCommand(), ...fields };
      notificationChannelRepository.findById.mockResolvedValue(generateNotificationChannel({ id: notificationCommand.notificationChannelId }));

      await service.send(notificationCommand);

      expect(emailSenderService.send).toHaveBeenCalledWith(expect.objectContaining({ category: undefined }));
    });

    it("hands the unsubscribe links of a promotional notification to the email", async () => {
      const { service, emailSenderService, notificationChannelRepository } = await setup();
      const unsubscribe = {
        url: "https://console.akash.network/unsubscribe?token=abc",
        oneClickUrl: "https://console-api.akash.network/v1/product-update-unsubscriptions?token=abc"
      };
      const notificationCommand: NotificationCommandDto = { ...createAlertCommand(), unsubscribe };
      notificationChannelRepository.findById.mockResolvedValue(generateNotificationChannel({ id: notificationCommand.notificationChannelId }));

      await service.send(notificationCommand);

      expect(emailSenderService.send).toHaveBeenCalledWith(expect.objectContaining({ unsubscribe }));
    });

    it("hands the document of a pre-rendered notification to the email", async () => {
      const { service, emailSenderService, notificationChannelRepository } = await setup();
      const alertCommand = createAlertCommand();
      const notificationCommand: NotificationCommandDto = { ...alertCommand, payload: { ...alertCommand.payload, html: "<!DOCTYPE html><p>Recap</p>" } };
      notificationChannelRepository.findById.mockResolvedValue(generateNotificationChannel({ id: notificationCommand.notificationChannelId }));

      await service.send(notificationCommand);

      expect(emailSenderService.send).toHaveBeenCalledWith(expect.objectContaining({ html: "<!DOCTYPE html><p>Recap</p>" }));
    });

    it("sends a notification with a recipient to that address alone, leaving out the channel's other addresses", async () => {
      const { service, emailSenderService, notificationChannelRepository } = await setup();
      const notificationCommand: NotificationCommandDto = { ...createAlertCommand(), recipient: "owner@example.com" };
      notificationChannelRepository.findById.mockResolvedValue(
        generateNotificationChannel({ id: notificationCommand.notificationChannelId, config: { addresses: ["owner@example.com", "billing@example.com"] } })
      );

      await service.send(notificationCommand);

      expect(emailSenderService.send).toHaveBeenCalledWith(expect.objectContaining({ addresses: ["owner@example.com"] }));
    });

    it("adds an alert that shows in the activity feed to the feed of the user who set it once its email is sent, whoever owns the channel", async () => {
      const { service, emailSenderService, notificationChannelRepository, activityFeedService } = await setup();
      const alertId = faker.string.uuid();
      const owner = { userId: faker.string.uuid(), organizationId: faker.string.uuid(), projectId: faker.string.uuid() };
      const notificationCommand = createAlertCommand({
        type: "deployment_reclaim_alert",
        alertId,
        ...owner,
        dedupeKey: `deployment_reclaim_alert.${alertId}`,
        dseq: "4242"
      });
      const notificationChannel = generateNotificationChannel({ id: notificationCommand.notificationChannelId, userId: faker.string.uuid() });
      notificationChannelRepository.findById.mockResolvedValue(notificationChannel);

      const result = await service.send(notificationCommand);

      expect(result.ok).toBe(true);
      expect(activityFeedService.addToFeed).toHaveBeenCalledWith({
        ...owner,
        type: "deployment_reclaim_alert",
        dedupeKey: `deployment_reclaim_alert.${alertId}`,
        meta: { alertId, summary: notificationCommand.payload.summary, dseq: "4242" }
      });
      expect(emailSenderService.send.mock.invocationCallOrder[0]).toBeLessThan(activityFeedService.addToFeed.mock.invocationCallOrder[0]);
    });

    it("adds each entry of a digest to the feed under its own summary, falling back to the email's", async () => {
      const { service, notificationChannelRepository, activityFeedService } = await setup();
      const entries = [0, 1].map(index => ({
        type: "deployment_closed_alert" as const,
        alertId: faker.string.uuid(),
        userId: faker.string.uuid(),
        organizationId: null,
        projectId: null,
        dedupeKey: `deployment_close.akash1owner.${index}`,
        dseq: String(index)
      }));
      const notificationCommand = createAlertCommand();
      notificationCommand.payload.feedEntries = [{ ...entries[0], summary: "Deployment 0 is now closed" }, undefined, entries[1]];
      notificationChannelRepository.findById.mockResolvedValue(generateNotificationChannel({ id: notificationCommand.notificationChannelId }));

      await service.send(notificationCommand);

      expect(activityFeedService.addToFeed.mock.calls.map(([activity]) => activity.meta)).toEqual([
        { alertId: entries[0].alertId, summary: "Deployment 0 is now closed", dseq: "0" },
        { alertId: entries[1].alertId, summary: notificationCommand.payload.summary, dseq: "1" }
      ]);
    });

    it("leaves the activity feed alone for a notification without a feed entry", async () => {
      const { service, emailSenderService, notificationChannelRepository, activityFeedService } = await setup();
      const notificationCommand = createAlertCommand();
      notificationChannelRepository.findById.mockResolvedValue(generateNotificationChannel({ id: notificationCommand.notificationChannelId }));

      const result = await service.send(notificationCommand);

      expect(result.ok).toBe(true);
      expect(emailSenderService.send).toHaveBeenCalled();
      expect(activityFeedService.addToFeed).not.toHaveBeenCalled();
    });

    it("sends no email for a channel whose addresses all wait for confirmation, and still files its alert in the feed", async () => {
      const { service, emailSenderService, notificationChannelRepository, activityFeedService, loggerService } = await setup();
      const notificationCommand = createAlertCommand({
        type: "wallet_balance_alert",
        alertId: faker.string.uuid(),
        userId: faker.string.uuid(),
        organizationId: null,
        projectId: null,
        dedupeKey: "wallet_balance_alert.1"
      });
      notificationChannelRepository.findById.mockResolvedValue(
        generateNotificationChannel({ id: notificationCommand.notificationChannelId, type: "email", config: { addresses: [] } })
      );

      const result = await service.send(notificationCommand);

      expect(result.ok).toBe(true);
      expect(emailSenderService.send).not.toHaveBeenCalled();
      expect(loggerService.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: "EMAIL_SKIPPED", notificationChannelId: notificationCommand.notificationChannelId })
      );
      expect(activityFeedService.addToFeed).toHaveBeenCalled();
    });

    it("answers an error without emailing for a channel type it cannot send to", async () => {
      const { service, emailSenderService, notificationChannelRepository } = await setup();
      const notificationCommand = createAlertCommand();
      notificationChannelRepository.findById.mockResolvedValue({
        ...generateNotificationChannel({ id: notificationCommand.notificationChannelId }),
        type: "sms" as "email"
      });

      const result = await service.send(notificationCommand);

      expect(result.err && result.val.code).toBe("UNSUPPORTED_NOTIFICATION_CHANNEL_TYPE");
      expect(emailSenderService.send).not.toHaveBeenCalled();
    });

    it("delivers the email once per channel and notification id", async () => {
      const { service, notificationDeliveryService, notificationChannelRepository } = await setup();
      const notificationCommand = { ...createAlertCommand(), notificationId: `creditsRunningLow.${faker.string.uuid()}` };
      notificationChannelRepository.findById.mockResolvedValue(generateNotificationChannel({ id: notificationCommand.notificationChannelId }));

      await service.send(notificationCommand);

      expect(notificationDeliveryService.deliverOnce).toHaveBeenCalledWith(
        { notificationChannelId: notificationCommand.notificationChannelId, notificationId: notificationCommand.notificationId },
        expect.any(Function)
      );
    });

    it("sends no second email for a notification its channel already got, and still files its alert in the feed", async () => {
      const { service, emailSenderService, notificationChannelRepository, activityFeedService, loggerService } = await setup({
        deliveryOutcome: "already_delivered"
      });
      const notificationCommand = {
        ...createAlertCommand({
          type: "wallet_balance_alert",
          alertId: faker.string.uuid(),
          userId: faker.string.uuid(),
          organizationId: null,
          projectId: null,
          dedupeKey: "wallet_balance_alert.1"
        }),
        notificationId: `creditsRunningLow.${faker.string.uuid()}`
      };
      notificationChannelRepository.findById.mockResolvedValue(generateNotificationChannel({ id: notificationCommand.notificationChannelId }));

      const result = await service.send(notificationCommand);

      expect(result.ok).toBe(true);
      expect(emailSenderService.send).not.toHaveBeenCalled();
      expect(loggerService.info).toHaveBeenCalledWith({
        event: "EMAIL_SKIPPED",
        reason: "Notification already delivered to the channel",
        notificationChannelId: notificationCommand.notificationChannelId,
        notificationId: notificationCommand.notificationId
      });
      expect(activityFeedService.addToFeed).toHaveBeenCalled();
    });

    it("answers an error, so the job is retried, while another attempt is delivering the notification", async () => {
      const { service, emailSenderService, notificationChannelRepository, activityFeedService, loggerService } = await setup({ deliveryOutcome: "in_flight" });
      const notificationCommand = {
        ...createAlertCommand({
          type: "wallet_balance_alert",
          alertId: faker.string.uuid(),
          userId: faker.string.uuid(),
          organizationId: null,
          projectId: null,
          dedupeKey: "wallet_balance_alert.1"
        }),
        notificationId: `creditsRunningLow.${faker.string.uuid()}`
      };
      notificationChannelRepository.findById.mockResolvedValue(generateNotificationChannel({ id: notificationCommand.notificationChannelId }));

      const result = (await service.send(notificationCommand)) as Err<RichError>;

      expect(result.err).toBe(true);
      expect(result.val).toMatchObject({
        message: "Notification is being delivered by another attempt",
        code: "NOTIFICATION_DELIVERY_IN_FLIGHT",
        data: { notificationChannelId: notificationCommand.notificationChannelId, notificationId: notificationCommand.notificationId }
      });
      expect(emailSenderService.send).not.toHaveBeenCalled();
      expect(loggerService.info).not.toHaveBeenCalled();
      expect(activityFeedService.addToFeed).not.toHaveBeenCalled();
    });

    it("logs no skipped email for a notification it delivered", async () => {
      const { service, notificationChannelRepository, loggerService } = await setup();
      const notificationCommand = createAlertCommand();
      notificationChannelRepository.findById.mockResolvedValue(generateNotificationChannel({ id: notificationCommand.notificationChannelId }));

      await service.send(notificationCommand);

      expect(loggerService.info).not.toHaveBeenCalled();
    });

    it("adds nothing to the activity feed when the email could not be sent", async () => {
      const { service, emailSenderService, notificationChannelRepository, activityFeedService } = await setup();
      const error = new Error("SendGrid is unavailable");
      const notificationCommand = createAlertCommand({
        type: "wallet_balance_alert",
        alertId: faker.string.uuid(),
        userId: faker.string.uuid(),
        organizationId: null,
        projectId: null,
        dedupeKey: "wallet_balance_alert.1"
      });
      notificationChannelRepository.findById.mockResolvedValue(generateNotificationChannel({ id: notificationCommand.notificationChannelId }));
      emailSenderService.send.mockRejectedValue(error);

      await expect(service.send(notificationCommand)).rejects.toBe(error);

      expect(activityFeedService.addToFeed).not.toHaveBeenCalled();
    });
  });

  function createAlertCommand(feedEntry?: NonNullable<NotificationCommandDto["payload"]["feedEntry"]>): NotificationCommandDto {
    return {
      notificationChannelId: faker.string.uuid(),
      payload: {
        summary: "Deployment 4242 is being reclaimed by the provider",
        description: "The provider has started reclaiming deployment 4242.",
        feedEntry
      }
    };
  }

  async function setup(input: { deliveryOutcome?: Exclude<NotificationDeliveryOutcome, "delivered"> } = {}) {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationRouterService,
        MockProvider(EmailSenderService),
        MockProvider(NotificationChannelRepository),
        MockProvider(ActivityFeedService),
        MockProvider(NotificationDeliveryService),
        MockProvider(LoggerService)
      ]
    }).compile();
    const notificationDeliveryService = module.get<MockProxy<NotificationDeliveryService>>(NotificationDeliveryService);
    notificationDeliveryService.deliverOnce.mockImplementation(async (_delivery, deliver) => {
      if (input.deliveryOutcome) return input.deliveryOutcome;

      await deliver();
      return "delivered";
    });

    return {
      service: module.get<NotificationRouterService>(NotificationRouterService),
      emailSenderService: module.get<MockProxy<EmailSenderService>>(EmailSenderService),
      notificationChannelRepository: module.get<MockProxy<NotificationChannelRepository>>(NotificationChannelRepository),
      activityFeedService: module.get<MockProxy<ActivityFeedService>>(ActivityFeedService),
      notificationDeliveryService,
      loggerService: module.get<MockProxy<LoggerService>>(LoggerService)
    };
  }
});
