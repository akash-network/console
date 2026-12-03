import { faker } from "@faker-js/faker";

import type { NotificationChannelOutput } from "@src/modules/notifications/repositories/notification-channel/notification-channel.repository";
import { notificationChannelConfigSchema } from "@src/modules/notifications/repositories/notification-channel/notification-channel.repository";

import { generateMock } from "@test/seeders/schema-mock.seeder";

export const generateNotificationChannel = ({
  id = faker.string.uuid(),
  name = faker.lorem.word(),
  userId = faker.string.uuid(),
  organizationId = null,
  type = faker.helpers.arrayElement<NotificationChannelOutput["type"]>(["email"]),
  config = generateMock(notificationChannelConfigSchema),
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
