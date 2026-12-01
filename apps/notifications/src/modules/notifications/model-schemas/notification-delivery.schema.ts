import { foreignKey, index, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { NotificationChannel } from "./notification-channel.schema";

export const NotificationDelivery = pgTable(
  "notification_deliveries",
  {
    notificationChannelId: uuid("notification_channel_id").notNull(),
    notificationId: text("notification_id").notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true })
  },
  table => [
    primaryKey({ name: "notification_deliveries_pk", columns: [table.notificationChannelId, table.notificationId] }),
    foreignKey({
      name: "notification_deliveries_notification_channel_id_fk",
      columns: [table.notificationChannelId],
      foreignColumns: [NotificationChannel.id]
    }).onDelete("cascade"),
    index("idx_notification_deliveries_claimed_at").on(table.claimedAt)
  ]
);
