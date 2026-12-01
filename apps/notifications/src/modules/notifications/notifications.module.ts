import { InjectDrizzle } from "@knaadh/nestjs-drizzle-pg";
import { Module, OnApplicationShutdown } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Client } from "pg";

import { CommonModule } from "@src/common/common.module";
import { DRIZZLE_PROVIDER_TOKEN } from "@src/infrastructure/db/config/db.config";
import { register } from "@src/infrastructure/db/db.module";
import type { FullSchema } from "@src/infrastructure/db/full-schema";
import { DbHealthzService } from "@src/infrastructure/db/services/db-healthz/db-healthz.service";
import moduleConfig from "@src/modules/notifications/config";
import { NotificationChannelRepository } from "./repositories/notification-channel/notification-channel.repository";
import { NotificationDeliveryRepository } from "./repositories/notification-delivery/notification-delivery.repository";
import { PendingAddressRepository } from "./repositories/pending-address/pending-address.repository";
import { ActivityFeedService } from "./services/activity-feed/activity-feed.service";
import { ActivityFeedClient } from "./services/activity-feed-client/activity-feed-client.service";
import { AddressConfirmationService } from "./services/address-confirmation/address-confirmation.service";
import { EmailSenderService } from "./services/email-sender/email-sender.service";
import { NotificationDeliveryService } from "./services/notification-delivery/notification-delivery.service";
import { NotificationRouterService } from "./services/notification-router/notification-router.service";
import { SendgridMailClient } from "./services/sendgrid-mail-client/sendgrid-mail-client.service";
import * as schema from "./model-schemas";

@Module({
  imports: [CommonModule, ConfigModule.forFeature(moduleConfig), ...register(schema)],
  providers: [
    SendgridMailClient,
    EmailSenderService,
    ActivityFeedClient,
    ActivityFeedService,
    NotificationRouterService,
    NotificationChannelRepository,
    NotificationDeliveryRepository,
    NotificationDeliveryService,
    PendingAddressRepository,
    AddressConfirmationService,
    DbHealthzService
  ],
  exports: [NotificationChannelRepository, NotificationRouterService, ActivityFeedService, EmailSenderService, AddressConfirmationService, DbHealthzService]
})
export class NotificationsModule implements OnApplicationShutdown {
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
