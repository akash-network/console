import { Injectable } from "@nestjs/common";

import { eventKeyRegistry } from "@src/common/config/event-key-registry.config";
import { BrokerService, Handler } from "@src/infrastructure/broker";
import { ChainBlockCreatedDto } from "@src/modules/alert/dto/chain-block-created.dto";
import { EventClosedDeploymentDto } from "@src/modules/alert/dto/event-closed-deployment.dto";
import { EventLeaseClosedDto } from "@src/modules/alert/dto/event-lease-closed.dto";
import { EventLeaseReclaimStartedDto } from "@src/modules/alert/dto/event-lease-reclaim-started.dto";
import { EventProviderMaintenanceOpenedDto } from "@src/modules/alert/dto/event-provider-maintenance-opened.dto";
import { ChainAlertService } from "@src/modules/alert/services/chain-alert/chain-alert.service";
import { LeaseClosedAlertService } from "@src/modules/alert/services/lease-closed-alert/lease-closed-alert.service";
import { ProviderMaintenanceAlertService } from "@src/modules/alert/services/provider-maintenance-alert/provider-maintenance-alert.service";
import { ReclaimAlertService } from "@src/modules/alert/services/reclaim-alert/reclaim-alert.service";
import { WalletBalanceAlertsService } from "@src/modules/alert/services/wallet-balance-alerts/wallet-balance-alerts.service";
import type { MessageCallback } from "@src/modules/alert/types/message-callback.type";

@Injectable()
export class ChainEventsHandler {
  constructor(
    private readonly chainMessageAlertService: ChainAlertService,
    private readonly walletBalanceAlertsService: WalletBalanceAlertsService,
    private readonly reclaimAlertService: ReclaimAlertService,
    private readonly leaseClosedAlertService: LeaseClosedAlertService,
    private readonly providerMaintenanceAlertService: ProviderMaintenanceAlertService,
    private readonly brokerService: BrokerService
  ) {}

  @Handler({
    key: eventKeyRegistry.blockCreated,
    dto: ChainBlockCreatedDto
  })
  async processBlock(block: ChainBlockCreatedDto): Promise<void> {
    await this.walletBalanceAlertsService.alertFor(block, this.#notifyAs("walletBalanceAlert"));
  }

  @Handler({
    key: eventKeyRegistry.eventCloseDeployment,
    dto: EventClosedDeploymentDto
  })
  async processDeploymentClosed(payload: EventClosedDeploymentDto): Promise<void> {
    await this.chainMessageAlertService.alertFor({ type: "CHAIN_EVENT", payload }, this.#notifyAs("chainEventAlert"));
  }

  @Handler({
    key: eventKeyRegistry.eventLeaseReclaimStarted,
    dto: EventLeaseReclaimStartedDto
  })
  async processLeaseReclaimStarted(payload: EventLeaseReclaimStartedDto): Promise<void> {
    await this.reclaimAlertService.alertFor(payload, this.#notifyAs("deploymentReclaimAlert"));
  }

  @Handler({
    key: eventKeyRegistry.eventLeaseClosed,
    dto: EventLeaseClosedDto
  })
  async processLeaseClosed(payload: EventLeaseClosedDto): Promise<void> {
    await this.leaseClosedAlertService.alertFor(payload);
  }

  #notifyAs(category: string): MessageCallback {
    return message => this.brokerService.publish(eventKeyRegistry.createNotification, { ...message, category });
  }

  @Handler({
    key: eventKeyRegistry.eventProviderMaintenanceOpened,
    dto: EventProviderMaintenanceOpenedDto
  })
  async processProviderMaintenanceOpened(payload: EventProviderMaintenanceOpenedDto): Promise<void> {
    await this.providerMaintenanceAlertService.alertFor(payload, message => this.brokerService.publish(eventKeyRegistry.createNotification, message));
  }
}
