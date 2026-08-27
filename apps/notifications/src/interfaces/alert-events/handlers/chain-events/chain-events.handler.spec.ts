import type { TestingModule } from "@nestjs/testing";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import type { MockProxy } from "vitest-mock-extended";

import { eventKeyRegistry } from "@src/common/config/event-key-registry.config";
import { BrokerService } from "@src/infrastructure/broker";
import { ChainBlockCreatedDto } from "@src/modules/alert/dto/chain-block-created.dto";
import { EventClosedDeploymentDto } from "@src/modules/alert/dto/event-closed-deployment.dto";
import { EventLeaseClosedDto } from "@src/modules/alert/dto/event-lease-closed.dto";
import { EventLeaseReclaimStartedDto } from "@src/modules/alert/dto/event-lease-reclaim-started.dto";
import { EventProviderMaintenanceOpenedDto } from "@src/modules/alert/dto/event-provider-maintenance-opened.dto";
import { ChainAlertService } from "@src/modules/alert/services/chain-alert/chain-alert.service";
import { DeploymentBalanceAlertsService } from "@src/modules/alert/services/deployment-balance-alerts/deployment-balance-alerts.service";
import { LeaseClosedAlertService } from "@src/modules/alert/services/lease-closed-alert/lease-closed-alert.service";
import { ProviderMaintenanceAlertService } from "@src/modules/alert/services/provider-maintenance-alert/provider-maintenance-alert.service";
import { ReclaimAlertService } from "@src/modules/alert/services/reclaim-alert/reclaim-alert.service";
import { WalletBalanceAlertsService } from "@src/modules/alert/services/wallet-balance-alerts/wallet-balance-alerts.service";
import { ChainEventsHandler } from "./chain-events.handler";

import { MockProvider } from "@test/mocks/provider.mock";
import { generateAlertMessage } from "@test/seeders/alert-message.seeder";
import { generateMock } from "@test/seeders/schema-mock.seeder";

describe(ChainEventsHandler.name, () => {
  describe("processDeploymentClosed", () => {
    it("publishes the chain event alerts it is handed as chain event emails", async () => {
      const { controller, chainMessageAlertService, brokerService } = await setup();

      const mockEvent = generateMock(EventClosedDeploymentDto.schema);
      const alertMessage = generateAlertMessage({});
      chainMessageAlertService.alertFor.mockImplementation((_, callback) => callback(alertMessage));

      await controller.processDeploymentClosed(mockEvent);

      expect(chainMessageAlertService.alertFor).toHaveBeenCalledWith({ type: "CHAIN_EVENT", payload: mockEvent }, expect.any(Function));
      expect(brokerService.publish).toHaveBeenCalledWith(eventKeyRegistry.createNotification, { ...alertMessage, category: "chainEventAlert" });
    });
  });

  describe("processLeaseReclaimStarted", () => {
    it("routes the reclaim event to the reclaim alert service and publishes its alerts as reclaim emails", async () => {
      const { controller, reclaimAlertService, brokerService } = await setup();

      const mockEvent = generateMock(EventLeaseReclaimStartedDto.schema);
      const alertMessage = generateAlertMessage({});
      reclaimAlertService.alertFor.mockImplementation((_, callback) => callback(alertMessage));

      await controller.processLeaseReclaimStarted(mockEvent);

      expect(reclaimAlertService.alertFor).toHaveBeenCalledWith(mockEvent, expect.any(Function));
      expect(brokerService.publish).toHaveBeenCalledWith(eventKeyRegistry.createNotification, { ...alertMessage, category: "deploymentReclaimAlert" });
    });
  });

  describe("processLeaseClosed", () => {
    it("routes the lease closed event to the lease closed alert service, which holds it for the deployment's closure email", async () => {
      const { controller, leaseClosedAlertService, brokerService } = await setup();

      const mockEvent = generateMock(EventLeaseClosedDto.schema);

      await controller.processLeaseClosed(mockEvent);

      expect(leaseClosedAlertService.alertFor).toHaveBeenCalledWith(mockEvent);
      expect(brokerService.publish).not.toHaveBeenCalled();
    });
  });

  describe("processBlock", () => {
    it("publishes wallet balance alerts as wallet balance emails and does not evaluate deployment escrow-balance alerts", async () => {
      const { controller, deploymentBalanceAlertsService, walletBalanceAlertsService, brokerService } = await setup();

      const mockBlock = generateMock(ChainBlockCreatedDto.schema);
      const alertMessage = generateAlertMessage({});
      walletBalanceAlertsService.alertFor.mockImplementation((_, callback) => callback(alertMessage));

      await controller.processBlock(mockBlock);

      expect(deploymentBalanceAlertsService.alertFor).not.toHaveBeenCalled();
      expect(walletBalanceAlertsService.alertFor).toHaveBeenCalledWith(mockBlock, expect.any(Function));
      expect(brokerService.publish).toHaveBeenCalledWith(eventKeyRegistry.createNotification, { ...alertMessage, category: "walletBalanceAlert" });
    });
  });

  describe("processProviderMaintenanceOpened", () => {
    it("routes provider maintenance through the notification broker", async () => {
      const { controller, providerMaintenanceAlertService, brokerService } = await setup();
      const event = generateMock(EventProviderMaintenanceOpenedDto.schema);
      const alertMessage = generateAlertMessage({});
      providerMaintenanceAlertService.alertFor.mockImplementation((_, callback) => callback(alertMessage));

      await controller.processProviderMaintenanceOpened(event);

      expect(providerMaintenanceAlertService.alertFor).toHaveBeenCalledWith(event, expect.any(Function));
      expect(brokerService.publish).toHaveBeenCalledWith(eventKeyRegistry.createNotification, alertMessage);
    });
  });

  async function setup() {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MockProvider(BrokerService),
        ChainEventsHandler,
        MockProvider(ChainAlertService),
        MockProvider(DeploymentBalanceAlertsService),
        MockProvider(WalletBalanceAlertsService),
        MockProvider(ReclaimAlertService),
        MockProvider(LeaseClosedAlertService),
        MockProvider(ProviderMaintenanceAlertService)
      ]
    }).compile();

    return {
      controller: module.get<ChainEventsHandler>(ChainEventsHandler),
      chainMessageAlertService: module.get<MockProxy<ChainAlertService>>(ChainAlertService),
      deploymentBalanceAlertsService: module.get<MockProxy<DeploymentBalanceAlertsService>>(DeploymentBalanceAlertsService),
      walletBalanceAlertsService: module.get<MockProxy<WalletBalanceAlertsService>>(WalletBalanceAlertsService),
      reclaimAlertService: module.get<MockProxy<ReclaimAlertService>>(ReclaimAlertService),
      leaseClosedAlertService: module.get<MockProxy<LeaseClosedAlertService>>(LeaseClosedAlertService),
      providerMaintenanceAlertService: module.get<MockProxy<ProviderMaintenanceAlertService>>(ProviderMaintenanceAlertService),
      brokerService: module.get<MockProxy<BrokerService>>(BrokerService)
    };
  }
});
