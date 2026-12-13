import { faker } from "@faker-js/faker";

import type { NotificationChannelOutput } from "@src/modules/notifications/repositories/notification-channel/notification-channel.repository";

export const generateNotificationChannel = ({
  id = faker.string.uuid(),
  name = faker.lorem.word(),
  userId = faker.string.uuid(),
  organizationId = null,
  type = faker.helpers.arrayElement<NotificationChannelOutput["type"]>(["email"]),
  config = { addresses: [faker.internet.email()] },
  isDefault = faker.datatype.boolean(),
  timezone = null,
  createdAt = new Date(),
  updatedAt = new Date()
}: Partial<NotificationChannelOutput>): NotificationChannelOutput => {
  return {
    id,
    userId,
    organizationId,
    name,
    type,
    config,
    createdAt,
    updatedAt,
    isDefault,
    timezone
  };
};
