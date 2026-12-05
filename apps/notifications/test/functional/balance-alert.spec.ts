import { faker } from "@faker-js/faker";
import { ConfigService } from "@nestjs/config";
import type { TestingModule } from "@nestjs/testing";
import { Test } from "@nestjs/testing";
import { describe, expect, it, vi } from "bun:test";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import nock from "nock";

import { eventKeyRegistry } from "@src/common/config/event-key-registry.config";
import { BrokerService } from "@src/infrastructure/broker";
import { DRIZZLE_PROVIDER_TOKEN } from "@src/infrastructure/db/config/db.config";
import AlertEventsModule from "@src/interfaces/alert-events/alert-events.module";
import { ChainEventsHandler } from "@src/interfaces/alert-events/handlers/chain-events/chain-events.handler";
import { ChainBlockCreatedDto } from "@src/modules/alert/dto/chain-block-created.dto";
import * as alertSchema from "@src/modules/alert/model-schemas";
import { NotificationChannel } from "@src/modules/notifications/model-schemas";

import { mockAkashAddress } from "@test/seeders/akash-address.seeder";
import { generateDeploymentBalanceAlert } from "@test/seeders/deployment-balance-alert.seeder";
import { generateNotificationChannel } from "@test/seeders/notification-channel.seeder";
import { generateMock } from "@test/seeders/schema-mock.seeder";
import { generateWalletBalanceAlert } from "@test/seeders/wallet-balance-alert.seeder";

describe("balance alerts", () => {
  it("does not evaluate DEPLOYMENT_BALANCE alerts on processBlock", async () => {
    const { module, chainApi, db, schema } = await setup();
    try {
      const controller = module.get(ChainEventsHandler);
      const brokerService = module.get(BrokerService);

      const owner = mockAkashAddress();
      const matchingDseq = faker.number.int({ min: 0, max: 999999 });
      const CURRENT_HEIGHT = 1000;

      vi.spyOn(brokerService, "publish").mockResolvedValue(undefined);

      const [notificationChannel] = await db
        .insert(schema.NotificationChannel)
        .values([generateNotificationChannel({})])
        .returning();

      const matchingAlert = generateDeploymentBalanceAlert({
        notificationChannelId: notificationChannel.id,
        conditions: {
          field: "balance",
          value: 10000000,
          operator: "lt"
        },
        params: {
          dseq: String(matchingDseq),
          owner
        },
        summary: `deployment low: ${matchingDseq}`,
        description: `deployment ${matchingDseq} balance is {{data.balance}} < 10000000 uAKT`,
        minBlockHeight: CURRENT_HEIGHT
      });

      await db.insert(schema.Alert).values([matchingAlert]);

      let deploymentInfoRequested = 0;

      chainApi
        .get("/akash/deployment/v1beta4/deployments/info")
        .query({
          "id.owner": owner,
          "id.dseq": String(matchingDseq)
        })
        .reply(200, () => {
          deploymentInfoRequested++;
          return {};
        });

      const message = generateMock(ChainBlockCreatedDto.schema);
      message.height = CURRENT_HEIGHT;

      await controller.processBlock(message);

      expect(deploymentInfoRequested).toBe(0);
      expect(brokerService.publish).not.toHaveBeenCalled();
    } finally {
      await module.close();
    }
  });

  it("sends a team wallet's WALLET_BALANCE alert email as before, with one feed entry per block it fires at for the user who set it", async () => {
    const { module, chainApi, db, schema } = await setup();
    try {
      const controller = module.get(ChainEventsHandler);
      const brokerService = module.get(BrokerService);
      const publish = vi.spyOn(brokerService, "publish").mockResolvedValue(undefined);
      const owner = mockAkashAddress();
      const organizationId = faker.string.uuid();
      const projectId = faker.string.uuid();
      const [notificationChannel] = await db
        .insert(schema.NotificationChannel)
        .values([generateNotificationChannel({ organizationId })])
        .returning();
      const alert = generateWalletBalanceAlert({
        userId: faker.string.uuid(),
        organizationId,
        projectId,
        notificationChannelId: notificationChannel.id,
        params: { owner, denom: "uakt" },
        conditions: { field: "balance", value: 10_000_000, operator: "lt" },
        summary:
          '{{#if (eq alert.next.status "TRIGGERED")}}Wallet balance is below {{formatBalance alert.next.conditions.value data.denom 2}}{{else}}Wallet balance is back above {{formatBalance alert.next.conditions.value data.denom 2}}{{/if}}',
        description: "Current balance is <strong>{{formatBalance data.amount data.denom 2}}</strong>.",
        status: "OK",
        minBlockHeight: 1000
      });
      await db.insert(schema.Alert).values([alert]);
      let balance = 9_000_000;
      chainApi
        .get(`/cosmos/bank/v1beta1/balances/${owner}/by_denom`)
        .query({ denom: "uakt" })
        .reply(200, () => ({ balance: { amount: String(balance), denom: "uakt" } }));

      await controller.processBlock({ height: 1000 });
      await controller.processBlock({ height: 1000 });
      balance = 11_000_000;
      await controller.processBlock({ height: 1010 });

      expect(publish.mock.calls).toEqual([
        [
          eventKeyRegistry.createNotification,
          {
            notificationChannelId: notificationChannel.id,
            category: "walletBalanceAlert",
            payload: {
              summary: "Wallet balance is below 10 AKT",
              description: "Current balance is <strong>9 AKT</strong>.",
              feedEntry: {
                type: "wallet_balance_alert",
                alertId: alert.id,
                userId: alert.userId,
                organizationId,
                projectId,
                dedupeKey: `wallet_balance_alert.${alert.id}.1000`
              }
            }
          }
        ],
        [
          eventKeyRegistry.createNotification,
          {
            notificationChannelId: notificationChannel.id,
            category: "walletBalanceAlert",
            payload: {
              summary: "Wallet balance is back above 10 AKT",
              description: "Current balance is <strong>11 AKT</strong>.",
              feedEntry: {
                type: "wallet_balance_alert",
                alertId: alert.id,
                userId: alert.userId,
                organizationId,
                projectId,
                dedupeKey: `wallet_balance_alert.${alert.id}.1010`
              }
            }
          }
        ]
      ]);
    } finally {
      await module.close();
    }
  });

  async function setup() {
    const module: TestingModule = await Test.createTestingModule({
      imports: [AlertEventsModule]
    }).compile();

    const chainApi = nock(module.get(ConfigService).getOrThrow("API_NODE_ENDPOINT")).persist();

    const schema = {
      ...alertSchema,
      NotificationChannel
    };
    const db = module.get<NodePgDatabase<typeof schema>>(DRIZZLE_PROVIDER_TOKEN);

    return {
      module,
      chainApi,
      db,
      schema
    };
  }
});
