import { faker } from "@faker-js/faker";
import { Test } from "@nestjs/testing";
import { describe, expect, it, onTestFinished, vi } from "bun:test";
import { addHours, addMinutes } from "date-fns";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Err } from "ts-results";

import { DRIZZLE_PROVIDER_TOKEN } from "@src/infrastructure/db/config/db.config";
import { NotificationHandler } from "@src/interfaces/notifications-events/handlers/notification/notification.handler";
import NotificationsEventsModule from "@src/interfaces/notifications-events/notifications-events.module";
import type { RichError } from "@src/lib/rich-error/rich-error";
import type { NotificationCommandDto } from "@src/modules/notifications/dto/NotificationCommand.dto";
import * as schema from "@src/modules/notifications/model-schemas";

import { generateNotificationChannel } from "@test/seeders/notification-channel.seeder";

describe("notification delivery", () => {
  it("emails a notification once when its job runs again after SendGrid took the email", async () => {
    const { handler, sendgrid, seedNotification } = await setup();
    const notification = await seedNotification();

    const results = [await handler.send(notification), await handler.send(notification)];

    expect(results.map(result => result.ok)).toEqual([true, true]);
    expect(sendgrid.emails).toHaveLength(1);
  });

  it("emails a notification once when a second job carries it while SendGrid still holds the first one's email", async () => {
    const { handler, sendgrid, seedNotification } = await setup();
    const notification = await seedNotification();
    const answerHeldEmail = sendgrid.holdNextAnswer();

    const first = handler.send(notification);
    await vi.waitFor(() => expect(sendgrid.emails).toHaveLength(1));
    const second = (await handler.send(notification)) as Err<RichError>;
    answerHeldEmail();
    const firstResult = await first;
    const third = await handler.send(notification);

    expect(second.val.code).toBe("NOTIFICATION_DELIVERY_IN_FLIGHT");
    expect([firstResult.ok, third.ok]).toEqual([true, true]);
    expect(sendgrid.emails).toHaveLength(1);
  });

  it("emails a notification on the retry that follows a SendGrid refusal", async () => {
    const { handler, sendgrid, seedNotification } = await setup();
    const notification = await seedNotification();
    sendgrid.answerNextWith(400);

    await expect(handler.send(notification)).rejects.toThrow("SendGrid answered 400");
    const retried = await handler.send(notification);

    expect(retried.ok).toBe(true);
    expect(sendgrid.emails).toHaveLength(2);
  });

  it("emails a notification on a retry once the attempt that died holding it is two minutes old", async () => {
    const { handler, sendgrid, seedNotification, db } = await setup();
    const notification = await seedNotification();
    const diedAt = new Date();
    await db
      .insert(schema.NotificationDelivery)
      .values({ notificationChannelId: notification.notificationChannelId, notificationId: notification.notificationId!, claimedAt: diedAt });

    vi.setSystemTime(addMinutes(diedAt, 1));
    const early = await handler.send(notification);
    vi.setSystemTime(addMinutes(diedAt, 3));
    const late = await handler.send(notification);

    expect([early.ok, late.ok]).toEqual([false, true]);
    expect(sendgrid.emails).toHaveLength(1);
  });

  it("emails the same notification id again a day later", async () => {
    const { handler, sendgrid, seedNotification } = await setup();
    const notification = await seedNotification();
    const firstSentAt = new Date();

    await handler.send(notification);
    vi.setSystemTime(addHours(firstSentAt, 23));
    await handler.send(notification);
    vi.setSystemTime(addHours(firstSentAt, 25));
    await handler.send(notification);

    expect(sendgrid.emails).toHaveLength(2);
  });

  it("emails each channel that is sent the same notification id", async () => {
    const { handler, sendgrid, seedNotification } = await setup();
    const notification = await seedNotification();
    const { notificationChannelId: otherChannelId } = await seedNotification();

    await handler.send(notification);
    await handler.send({ ...notification, notificationChannelId: otherChannelId });

    expect(sendgrid.emails).toHaveLength(2);
  });

  it("emails a notification without an id every time it is sent", async () => {
    const { handler, sendgrid, seedNotification } = await setup();
    const { notificationId, ...notification } = await seedNotification();

    await handler.send(notification);
    await handler.send(notification);

    expect(sendgrid.emails).toHaveLength(2);
  });

  async function setup() {
    const emails: unknown[] = [];
    const nextStatuses: number[] = [];
    let heldAnswer = Promise.resolve();
    const sendgridServer = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      emails.push(JSON.parse(Buffer.concat(chunks).toString()));
      await heldAnswer;
      response.writeHead(nextStatuses.shift() ?? 202);
      response.end();
    });
    await new Promise<void>(resolve => sendgridServer.listen(0, "127.0.0.1", resolve));
    onTestFinished(async () => {
      sendgridServer.closeAllConnections();
      await new Promise<void>(resolve => sendgridServer.close(() => resolve()));
    });
    vi.stubEnv("SENDGRID_API_BASE_URL", `http://127.0.0.1:${(sendgridServer.address() as AddressInfo).port}`);
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.unstubAllEnvs();
      vi.useRealTimers();
    });
    const module = await Test.createTestingModule({ imports: [NotificationsEventsModule] }).compile();
    onTestFinished(() => module.close());
    const db = module.get<NodePgDatabase<typeof schema>>(DRIZZLE_PROVIDER_TOKEN);

    async function seedNotification(): Promise<NotificationCommandDto> {
      const [channel] = await db
        .insert(schema.NotificationChannel)
        .values(generateNotificationChannel({ isDefault: false, config: { addresses: [faker.internet.email()] } }))
        .returning();

      return {
        notificationChannelId: channel.id,
        notificationId: `creditsRunningLow.${faker.string.uuid()}`,
        payload: { summary: "Your Akash credits are running low", description: "Add credits to keep your deployments running." }
      };
    }

    return {
      handler: module.get(NotificationHandler),
      sendgrid: {
        emails,
        answerNextWith: (status: number) => nextStatuses.push(status),
        holdNextAnswer: () => {
          const { promise, resolve } = Promise.withResolvers<void>();
          heldAnswer = promise;
          return resolve;
        }
      },
      seedNotification,
      db
    };
  }
});
