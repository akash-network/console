import { InjectDrizzle } from "@knaadh/nestjs-drizzle-pg";
import { Module, OnApplicationShutdown } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Client } from "pg";

import { CommonModule } from "@src/common/common.module";
import { BrokerModule } from "@src/infrastructure/broker";
import { DRIZZLE_PROVIDER_TOKEN } from "@src/infrastructure/db/config/db.config";
import { register } from "@src/infrastructure/db/db.module";
import type { FullSchema } from "@src/infrastructure/db/full-schema";
import { DbHealthzService } from "@src/infrastructure/db/services/db-healthz/db-healthz.service";
import { AlertRepository } from "@src/modules/alert/repositories/alert/alert.repository";
import { ClosureNoticeRepository } from "@src/modules/alert/repositories/closure-notice/closure-notice.repository";
import { ProviderTierDemotionRepository } from "@src/modules/alert/repositories/provider-tier-demotion/provider-tier-demotion.repository";
import { ChainAlertService } from "@src/modules/alert/services/chain-alert/chain-alert.service";
import { ClosureAlertService } from "@src/modules/alert/services/closure-alert/closure-alert.service";
import { DeploymentAlertService } from "@src/modules/alert/services/deployment-alert/deployment-alert.service";
import { LeaseClosedAlertService } from "@src/modules/alert/services/lease-closed-alert/lease-closed-alert.service";
import { ProviderActiveLeasesService } from "@src/modules/alert/services/provider-active-leases/provider-active-leases.service";
import { ProviderMaintenanceAlertService } from "@src/modules/alert/services/provider-maintenance-alert/provider-maintenance-alert.service";
import { ProviderTierDemotionAlertService } from "@src/modules/alert/services/provider-tier-demotion-alert/provider-tier-demotion-alert.service";
import { ProviderTierDemotionFeedService } from "@src/modules/alert/services/provider-tier-demotion-feed/provider-tier-demotion-feed.service";
import { ReclaimAlertService } from "@src/modules/alert/services/reclaim-alert/reclaim-alert.service";
import { WalletBalanceAlertsService } from "@src/modules/alert/services/wallet-balance-alerts/wallet-balance-alerts.service";
import { HTTP_SDK_PROVIDERS } from "./providers/http-sdk.provider";
import { AlertMessageService } from "./services/alert-message/alert-message.service";
import { ConditionsMatcherService } from "./services/conditions-matcher/conditions-matcher.service";
import { DeploymentService } from "./services/deployment/deployment.service";
import { DeploymentBalanceAlertsService } from "./services/deployment-balance-alerts/deployment-balance-alerts.service";
import { DeploymentNameClient } from "./services/deployment-name-client/deployment-name-client.service";
import { DeploymentReferenceService } from "./services/deployment-reference/deployment-reference.service";
import { ProviderHostService } from "./services/provider-host/provider-host.service";
import { TemplateService } from "./services/template/template.service";
import moduleConfig from "./config";
import * as schema from "./model-schemas";

@Module({
  imports: [CommonModule, BrokerModule, ...register(schema), ConfigModule.forFeature(moduleConfig)],
  providers: [
    AlertRepository,
    ChainAlertService,
    DeploymentBalanceAlertsService,
    WalletBalanceAlertsService,
    ConditionsMatcherService,
    AlertMessageService,
    DeploymentService,
    DeploymentNameClient,
    DeploymentReferenceService,
    ProviderHostService,
    TemplateService,
    DeploymentAlertService,
    ReclaimAlertService,
    LeaseClosedAlertService,
    ClosureNoticeRepository,
    ClosureAlertService,
    ProviderActiveLeasesService,
    ProviderMaintenanceAlertService,
    ProviderTierDemotionRepository,
    ProviderTierDemotionFeedService,
    ProviderTierDemotionAlertService,
    DbHealthzService,
    ...HTTP_SDK_PROVIDERS
  ],
  exports: [
    ChainAlertService,
    DeploymentBalanceAlertsService,
    WalletBalanceAlertsService,
    AlertRepository,
    DeploymentAlertService,
    ReclaimAlertService,
    LeaseClosedAlertService,
    ClosureAlertService,
    ProviderMaintenanceAlertService,
    DbHealthzService
  ]
})
export class AlertModule implements OnApplicationShutdown {
  constructor(@InjectDrizzle(DRIZZLE_PROVIDER_TOKEN) private readonly db: NodePgDatabase<FullSchema>) {}

  async onApplicationShutdown(): Promise<void> {
    await (
      this.db as unknown as {
        session: {
          client: Client;
        };
      }
    ).session.client.end();
  }
}
