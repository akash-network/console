import { faker } from "@faker-js/faker";
import type { INestApplication } from "@nestjs/common";
import { Module } from "@nestjs/common";
import type { TestingModule } from "@nestjs/testing";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "bun:test";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import request from "supertest";

import { LoggerService } from "@src/common/services/logger/logger.service";
import { DRIZZLE_PROVIDER_TOKEN } from "@src/infrastructure/db/config/db.config";
import { HttpExceptionFilter } from "@src/interfaces/rest/filters/http-exception/http-exception.filter";
import { chainMessageCreateInputSchema } from "@src/interfaces/rest/http-schemas/alert.http-schema";
import { HttpResultInterceptor } from "@src/interfaces/rest/interceptors/http-result/http-result.interceptor";
import RestModule from "@src/interfaces/rest/rest.module";
import type * as alertSchema from "@src/modules/alert/model-schemas";
import type { AlertOutput } from "@src/modules/alert/repositories/alert/alert.repository";
import { AlertRepository } from "@src/modules/alert/repositories/alert/alert.repository";
import { NotificationChannel } from "@src/modules/notifications/model-schemas";

import { generateNotificationChannel } from "@test/seeders/notification-channel.seeder";
import { generateMock } from "@test/seeders/schema-mock.seeder";

type AlertOutputMeta = Pick<AlertOutput, "id" | "userId">;

describe("Alerts CRUD", () => {
  it("should perform all CRUD operations against raw alerts", async () => {
    // NOTE: change this when there's a role that can create alerts
    const HAS_ROLE_TO_CREATE_ALERTS = false;
    const { app, userId, notificationChannelId, otherNotificationChannelId, foreignNotificationChannelId } = await setup();

    const alert = HAS_ROLE_TO_CREATE_ALERTS ? await shouldCreate(userId, notificationChannelId, app) : await prepareAlert(userId, notificationChannelId, app);
    await shouldUpdate(alert, otherNotificationChannelId, app);
    await shouldRejectForeignNotificationChannel(alert, otherNotificationChannelId, foreignNotificationChannelId, app);
    await shouldRead(alert, app);
    await shouldDelete(alert, app);

    await app.close();
  });

  it("answers 400 to alert ids that are not uuids", async () => {
    const { app, userId } = await setup();
    const server = app.getHttpServer();

    const responses = [
      await request(server).get("/v1/alerts/xyz").set("x-user-id", userId),
      await request(server).get("/v1/alerts/..%2fhealth").set("x-user-id", userId),
      await request(server).get("/v1/alerts/%2e%2e%2fhealth").set("x-user-id", userId),
      await request(server)
        .patch("/v1/alerts/..%2fhealth")
        .set("x-user-id", userId)
        .send({ data: { enabled: false } }),
      await request(server).delete("/v1/alerts/..%2fhealth").set("x-user-id", userId)
    ];

    expect(responses.map(res => res.status)).toEqual([400, 400, 400, 400, 400]);

    await app.close();
  });

  it("keeps a disabled alert disabled when a patch leaves enabled out", async () => {
    const { app, userId, notificationChannelId } = await setup();
    const alert = await prepareAlert(userId, notificationChannelId, app, { enabled: false });

    const res = await request(app.getHttpServer())
      .patch(`/v1/alerts/${alert.id}`)
      .set("x-user-id", userId)
      .send({ data: { name: "Renamed alert" } });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ name: "Renamed alert", enabled: false });

    await app.close();
  });

  async function prepareAlert(
    userId: string,
    notificationChannelId: string,
    app: INestApplication,
    { enabled }: { enabled: boolean } = { enabled: true }
  ): Promise<AlertOutputMeta> {
    const repository = app.get(AlertRepository);
    const { params, ...input } = generateMock(chainMessageCreateInputSchema);
    const alert = await repository.create({
      ...input,
      name: input.name || faker.lorem.words(3),
      summary: input.summary || faker.lorem.sentence(),
      description: input.description || faker.lorem.sentence(),
      userId,
      notificationChannelId,
      enabled
    });

    return {
      id: alert.id,
      userId
    };
  }

  async function shouldCreate(userId: string, notificationChannelId: string, app: INestApplication): Promise<AlertOutputMeta> {
    const { params, ...input } = generateMock(chainMessageCreateInputSchema);
    input.notificationChannelId = notificationChannelId;
    input.enabled = true;

    const res = await request(app.getHttpServer()).post("/v1/alerts").set("x-user-id", userId).send({ data: input });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      ...input,
      userId,
      id: expect.any(String),
      status: "OK",
      createdAt: expect.any(String),
      updatedAt: expect.any(String)
    });

    return {
      id: res.body.data.id,
      userId
    };
  }

  async function shouldUpdate(alert: AlertOutputMeta, otherNotificationChannelId: string, app: INestApplication) {
    const update = {
      name: "Updated alert name",
      notificationChannelId: otherNotificationChannelId,
      conditions: { operator: "lt" as const, field: "balance", value: 100 },
      enabled: false
    };

    const res = await request(app.getHttpServer()).patch(`/v1/alerts/${alert.id}`).set("x-user-id", alert.userId).send({ data: update });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject(update);
  }

  async function shouldRejectForeignNotificationChannel(
    alert: AlertOutputMeta,
    otherNotificationChannelId: string,
    foreignNotificationChannelId: string,
    app: INestApplication
  ) {
    const res = await request(app.getHttpServer())
      .patch(`/v1/alerts/${alert.id}`)
      .set("x-user-id", alert.userId)
      .send({ data: { notificationChannelId: foreignNotificationChannelId } });

    expect(res.status).toBe(404);

    const getRes = await request(app.getHttpServer()).get(`/v1/alerts/${alert.id}`).set("x-user-id", alert.userId);
    expect(getRes.body.data.notificationChannelId).toBe(otherNotificationChannelId);
  }

  async function shouldRead(alert: AlertOutputMeta, app: INestApplication) {
    const res = await request(app.getHttpServer()).get(`/v1/alerts/${alert.id}`).set("x-user-id", alert.userId);

    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(alert.id);
  }

  async function shouldDelete(alert: AlertOutputMeta, app: INestApplication) {
    const deleteRes = await request(app.getHttpServer()).delete(`/v1/alerts/${alert.id}`).set("x-user-id", alert.userId);
    const getRes = await request(app.getHttpServer()).get(`/v1/alerts/${alert.id}`).set("x-user-id", alert.userId);

    expect(deleteRes.status).toBe(200);
    expect(deleteRes.body.data.id).toBe(alert.id);

    expect(getRes.status).toBe(404);
  }

  async function setup(): Promise<{
    app: INestApplication;
    notificationChannelId: string;
    otherNotificationChannelId: string;
    foreignNotificationChannelId: string;
    userId: string;
  }> {
    @Module({
      imports: [RestModule]
    })
    class TestModule {}

    const module: TestingModule = await Test.createTestingModule({
      imports: [TestModule]
    }).compile();

    const app = module.createNestApplication();
    app.enableVersioning();
    app.useGlobalInterceptors(new HttpResultInterceptor());
    app.useGlobalFilters(new HttpExceptionFilter(await app.resolve(LoggerService)));

    await app.init();

    const userId = faker.string.uuid();
    const foreignUserId = faker.string.uuid();
    const db = module.get<NodePgDatabase<typeof alertSchema & { NotificationChannel: typeof NotificationChannel }>>(DRIZZLE_PROVIDER_TOKEN);
    const [notificationChannel, otherNotificationChannel, foreignNotificationChannel] = await db
      .insert(NotificationChannel)
      .values([
        generateNotificationChannel({ userId, isDefault: false }),
        generateNotificationChannel({ userId, isDefault: false }),
        generateNotificationChannel({ userId: foreignUserId, isDefault: false })
      ])
      .returning();

    return {
      app,
      notificationChannelId: notificationChannel.id,
      otherNotificationChannelId: otherNotificationChannel.id,
      foreignNotificationChannelId: foreignNotificationChannel.id,
      userId
    };
  }
});
