import type { MockProxy } from "@akashnetwork/dev-config/test/mock";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { ConfigModule, ConfigService, registerAs } from "@nestjs/config";
import type { TestingModule } from "@nestjs/testing";
import { Test } from "@nestjs/testing";
import { describe, expect, it, vi } from "bun:test";
import type { PoolClient } from "pg";
import { Pool } from "pg";
import { PgBoss } from "pg-boss";

import { eventKeyRegistry } from "@src/common/config/event-key-registry.config";
import { LoggerService } from "@src/common/services/logger/logger.service";
import type { BrokerConfig } from "@src/infrastructure/broker/config";
import { NAMESPACE } from "@src/infrastructure/broker/config";
import { BrokerService } from "./broker.service";

import { MockProvider } from "@test/mocks/provider.mock";
import { generateEnvBrokerConfig } from "@test/seeders/broker-config.seeder";

describe(BrokerService.name, () => {
  it("should be defined", async () => {
    const { service } = await setup();

    expect(service).toBeDefined();
  });

  describe("publish", () => {
    it("should publish an event to PgBoss", async () => {
      const { service, pgBoss } = await setup();

      const eventName = eventKeyRegistry.blockCreated;
      const eventPayload = { height: faker.number.int() };

      await service.publish(eventName, eventPayload);

      expect(pgBoss.publish).toHaveBeenCalledWith(eventName, eventPayload);
    });
  });

  describe("createSubscribedQueue", () => {
    it("creates the event's queue with the given policy, then subscribes the event to it", async () => {
      const { service, pgBoss, configService } = await setup();
      const queueName = `${configService.getOrThrow("broker.APP_NAME")}.${eventKeyRegistry.closureAlertsDue}`;

      await service.createSubscribedQueue(eventKeyRegistry.closureAlertsDue, { policy: "short" });

      expect(pgBoss.createQueue).toHaveBeenCalledWith(queueName, { policy: "short" });
      expect(pgBoss.subscribe).toHaveBeenCalledWith(eventKeyRegistry.closureAlertsDue, queueName);
      expect(pgBoss.createQueue).toHaveBeenCalledBefore(pgBoss.subscribe);
    });
  });

  describe("subscribe", () => {
    it("should create a queue, subscribe to it, and start workers", async () => {
      const { service, pgBoss, configService } = await setup();

      const eventName = faker.string.alphanumeric(10);
      const queueName = `${configService.getOrThrow("broker.APP_NAME")}.${eventName}`;
      const options = { prefetchCount: faker.number.int({ min: 1, max: 5 }) };
      const handler = vi.fn();

      await service.subscribe(eventName, options, handler);

      expect(pgBoss.createQueue).toHaveBeenCalledWith(queueName);
      expect(pgBoss.updateQueue).not.toHaveBeenCalled();
      expect(pgBoss.subscribe).toHaveBeenCalledWith(eventName, queueName);
      expect(pgBoss.work).toHaveBeenCalledTimes(options.prefetchCount);
      expect(pgBoss.work).toHaveBeenCalledWith(queueName, expect.any(Function));
    });

    it("applies the retry settings to the queue, including one created by an earlier release", async () => {
      const { service, pgBoss, configService } = await setup();

      const eventName = faker.string.alphanumeric(10);
      const queueName = `${configService.getOrThrow("broker.APP_NAME")}.${eventName}`;
      const retry = { retryLimit: 8, retryDelay: 30, retryBackoff: true, retryDelayMax: 1800 };

      await service.subscribe(eventName, { prefetchCount: 1, retry }, vi.fn());

      expect(pgBoss.updateQueue).toHaveBeenCalledWith(queueName, retry);
      expect(pgBoss.createQueue.mock.invocationCallOrder[0]).toBeLessThan(pgBoss.updateQueue.mock.invocationCallOrder[0]);
      expect(pgBoss.updateQueue.mock.invocationCallOrder[0]).toBeLessThan(pgBoss.work.mock.invocationCallOrder[0]);
    });
  });

  describe("publishAll", () => {
    it("should publish multiple events in a transaction", async () => {
      const { service, pgBoss, pool } = await setup();
      const poolClient = mock<PoolClient>();
      // @ts-expect-error Pool.connect has overloaded signatures; TS resolves to the callback variant returning void
      pool.connect.mockResolvedValue(poolClient);

      const events = [
        {
          eventName: faker.string.alphanumeric(10),
          event: { data: faker.lorem.sentence() }
        },
        {
          eventName: faker.string.alphanumeric(10),
          event: { data: faker.lorem.sentence() }
        }
      ];

      await service.publishAll(events);

      expect(poolClient.query).toHaveBeenCalledWith("BEGIN");
      expect(pgBoss.publish).toHaveBeenCalledTimes(2);
      events.forEach(event => {
        expect(pgBoss.publish).toHaveBeenCalledWith(event.eventName, event.event, expect.objectContaining({ db: expect.any(Object) }));
      });
      expect(poolClient.query).toHaveBeenCalledWith("COMMIT");
      expect(poolClient.release).toHaveBeenCalled();
    });

    it("should rollback the transaction if publishing fails", async () => {
      const { service, pgBoss, pool } = await setup();
      const poolClient = mock<PoolClient>();
      // @ts-expect-error Pool.connect has overloaded signatures; TS resolves to the callback variant returning void
      pool.connect.mockResolvedValue(poolClient);

      const events = [
        {
          eventName: faker.string.alphanumeric(10),
          event: { data: faker.lorem.sentence() }
        }
      ];

      const error = new Error(faker.lorem.sentence());
      pgBoss.publish.mockRejectedValue(error);

      await expect(service.publishAll(events)).rejects.toThrow(error.message);
      expect(poolClient.query).toHaveBeenCalledWith("BEGIN");
      expect(poolClient.query).toHaveBeenCalledWith("ROLLBACK");
      expect(poolClient.release).toHaveBeenCalled();
    });
  });

  async function setup(): Promise<{
    module: TestingModule;
    service: BrokerService;
    pgBoss: MockProxy<PgBoss>;
    pool: MockProxy<Pool>;
    configService: ConfigService<BrokerConfig>;
  }> {
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forFeature(registerAs(NAMESPACE, () => generateEnvBrokerConfig()))],
      providers: [BrokerService, MockProvider(PgBoss), MockProvider(Pool), MockProvider(LoggerService)]
    }).compile();

    return {
      module,
      service: module.get<BrokerService>(BrokerService),
      pgBoss: module.get<MockProxy<PgBoss>>(PgBoss),
      pool: module.get<MockProxy<Pool>>(Pool),
      configService: module.get(ConfigService)
    };
  }
});
