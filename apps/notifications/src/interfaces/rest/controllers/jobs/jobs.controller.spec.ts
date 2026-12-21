import { Test } from "@nestjs/testing";
import { describe, expect, it, vi } from "bun:test";
import { hoursToMilliseconds } from "date-fns";

import { eventKeyRegistry } from "@src/common/config/event-key-registry.config";
import { BrokerService } from "@src/infrastructure/broker/services/broker/broker.service";
import { NotificationChannelRepository } from "@src/modules/notifications/repositories/notification-channel/notification-channel.repository";
import { AuthService } from "../../services/auth/auth.service";
import { notificationChannelOutputSchema } from "../notification-channel/notification-channel.controller";
import { JobsController } from "./jobs.controller";

import { MockProvider } from "@test/mocks/provider.mock";
import { generateMock } from "@test/seeders/schema-mock.seeder";

describe(JobsController.name, () => {
  describe("createNotification", () => {
    it("returns 400 if notificationChannelId is not specified and no default notification channel exists", async () => {
      const findDefault = vi.fn(async () => undefined);
      const module = await setup({
        findDefault
      });

      const result = await module.get(JobsController).createNotification({
        notificationId: "notifyAboutStartTrial",
        payload: {
          description: "test",
          summary: "test"
        }
      });

      expect(findDefault).toHaveBeenCalledWith(module.get(AuthService).defaultChannelOwner);
      expect(result.mapErr(err => err.getStatus()).val).toEqual(400);
    });

    it("returns 400 if notificationChannelId is specified and no notification channel exists", async () => {
      const findById = vi.fn(async () => undefined);
      const module = await setup({
        findById
      });

      const result = await module.get(JobsController).createNotification({
        notificationChannelId: "notificationChannelId",
        notificationId: "notifyAboutStartTrial",
        payload: {
          description: "test",
          summary: "test"
        }
      });

      expect(findById).toHaveBeenCalledWith("notificationChannelId");
      expect(result.mapErr(err => err.getStatus()).val).toEqual(400);
    });

    it("returns 400 without looking for a channel or queuing anything when a pre-rendered email comes without unsubscribe links", async () => {
      const findDefault = vi.fn(async () => ({ ...generateMock(notificationChannelOutputSchema), organizationId: null }));
      const module = await setup({ findDefault });

      const result = await module.get(JobsController).createNotification({
        notificationId: "yearRecap.2026.user",
        payload: { description: "test", summary: "test", html: "<!DOCTYPE html><p>Recap</p>" }
      });

      expect(result.mapErr(err => [err.getStatus(), err.getResponse()]).val).toEqual([
        400,
        { message: "A pre-rendered email must come with its unsubscribe links", code: "PRE_RENDERED_EMAIL_WITHOUT_UNSUBSCRIBE" }
      ]);
      expect(findDefault).not.toHaveBeenCalled();
      expect(module.get(BrokerService).publish).not.toHaveBeenCalled();
    });

    it("queues a pre-rendered email that comes with its unsubscribe links", async () => {
      const channel = { ...generateMock(notificationChannelOutputSchema), organizationId: null };
      const module = await setup({ findDefault: vi.fn(async () => channel) });
      const unsubscribe = {
        url: "https://console.akash.network/unsubscribe?token=abc",
        oneClickUrl: "https://console-api.akash.network/v1/product-update-unsubscriptions?token=abc"
      };
      const payload = { description: "test", summary: "test", html: "<!DOCTYPE html><p>Recap</p>" };

      const result = await module.get(JobsController).createNotification({ notificationId: "yearRecap.2026.user", payload, unsubscribe });

      expect(result.ok).toBe(true);
      expect(module.get(BrokerService).publish).toHaveBeenCalledWith(
        eventKeyRegistry.createNotification,
        expect.objectContaining({ payload, unsubscribe }),
        expect.anything()
      );
    });

    it("creates a notification job if notificationChannelId is specified and notification channel exists", async () => {
      const channel = { ...generateMock(notificationChannelOutputSchema), organizationId: null };
      const findDefault = vi.fn(async () => channel);
      const module = await setup({
        findDefault
      });

      const result = await module.get(JobsController).createNotification({
        notificationId: "notifyAboutStartTrial",
        payload: {
          description: "test",
          summary: "test"
        }
      });

      expect(findDefault).toHaveBeenCalledWith(module.get(AuthService).defaultChannelOwner);
      expect(result.ok).toBe(true);
      expect(module.get(BrokerService).publish).toHaveBeenCalledWith(
        eventKeyRegistry.createNotification,
        {
          notificationChannelId: channel.id,
          notificationId: "notifyAboutStartTrial",
          payload: {
            description: "test",
            summary: "test"
          }
        },
        {
          singletonKey: "notifyAboutStartTrial"
        }
      );
    });

    it("creates a notification job if notificationChannelId is not specified and default notification channel exists", async () => {
      const channel = { ...generateMock(notificationChannelOutputSchema), organizationId: null };
      const findById = vi.fn(async () => channel);
      const module = await setup({
        findById
      });

      const result = await module.get(JobsController).createNotification({
        notificationChannelId: channel.id,
        notificationId: "notifyAboutStartTrial",
        payload: {
          description: "test",
          summary: "test"
        }
      });

      expect(findById).toHaveBeenCalledWith(channel.id);
      expect(result.ok).toBe(true);
      expect(module.get(BrokerService).publish).toHaveBeenCalledWith(
        eventKeyRegistry.createNotification,
        {
          notificationChannelId: channel.id,
          notificationId: "notifyAboutStartTrial",
          payload: {
            description: "test",
            summary: "test"
          }
        },
        {
          singletonKey: "notifyAboutStartTrial"
        }
      );
    });

    it("publishes the unsubscribe links and the one recipient of a promotional notification with its job", async () => {
      const channel = { ...generateMock(notificationChannelOutputSchema), organizationId: null };
      const module = await setup({ findDefault: vi.fn(async () => channel) });
      const unsubscribe = {
        url: "https://console.akash.network/unsubscribe?token=abc",
        oneClickUrl: "https://console-api.akash.network/v1/product-update-unsubscriptions?token=abc"
      };

      await module.get(JobsController).createNotification({
        notificationId: "firstPurchaseBonusWindowOpened",
        payload: {
          description: "test",
          summary: "test"
        },
        unsubscribe,
        recipient: "owner@example.com"
      });

      expect(module.get(BrokerService).publish).toHaveBeenCalledWith(
        eventKeyRegistry.createNotification,
        {
          notificationChannelId: channel.id,
          notificationId: "firstPurchaseBonusWindowOpened",
          payload: {
            description: "test",
            summary: "test"
          },
          unsubscribe,
          recipient: "owner@example.com"
        },
        {
          singletonKey: "firstPurchaseBonusWindowOpened"
        }
      );
    });

    it("publishes a notification job which startsAfter specified time and expires in 24 hours", async () => {
      const channel = { ...generateMock(notificationChannelOutputSchema), organizationId: null };
      const findDefault = vi.fn(async () => channel);
      const module = await setup({
        findDefault
      });

      const startAfter = new Date(Date.now() + hoursToMilliseconds(1));
      await module.get(JobsController).createNotification({
        notificationId: "notifyAbout1WeekTrial",
        startAfter: startAfter.toISOString(),
        payload: {
          description: "test",
          summary: "test"
        }
      });

      expect(module.get(BrokerService).publish).toHaveBeenCalledWith(
        eventKeyRegistry.createNotification,
        {
          notificationChannelId: channel.id,
          notificationId: "notifyAbout1WeekTrial",
          payload: {
            description: "test",
            summary: "test"
          }
        },
        {
          singletonKey: "notifyAbout1WeekTrial",
          startAfter
        }
      );
    });
  });

  async function setup(input?: { findDefault?: NotificationChannelRepository["findDefault"]; findById?: NotificationChannelRepository["findById"] }) {
    const module = await Test.createTestingModule({
      controllers: [JobsController],
      providers: [
        // keep new lines
        MockProvider(BrokerService),
        MockProvider(AuthService, {
          userId: "defaultUserId",
          defaultChannelOwner: { kind: "user", userId: "defaultUserId", organizationId: null }
        }),
        MockProvider(NotificationChannelRepository, {
          accessibleBy() {
            return this;
          },
          findDefault: input?.findDefault,
          findById: input?.findById
        })
      ]
    }).compile();

    return module;
  }
});
