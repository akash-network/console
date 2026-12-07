import { createMongoAbility, ForbiddenError } from "@casl/ability";
import { faker } from "@faker-js/faker";
import { ConfigModule } from "@nestjs/config";
import type { TestingModule } from "@nestjs/testing";
import { Test } from "@nestjs/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { createHash } from "node:crypto";

import { DRIZZLE_PROVIDER_TOKEN } from "@src/infrastructure/db/config/db.config";
import { register } from "@src/infrastructure/db/db.module";
import * as schema from "@src/modules/notifications/model-schemas";
import {
  type DefaultChannelOwner,
  notificationChannelConfigSchema,
  type NotificationChannelInput,
  NotificationChannelRepository
} from "./notification-channel.repository";

import { generateNotificationChannel } from "@test/seeders/notification-channel.seeder";
import { TestDatabaseService } from "@test/services/test-database.service";

describe(NotificationChannelRepository.name, () => {
  const testDbService = new TestDatabaseService(expect.getState().testPath!);

  beforeAll(async () => {
    await testDbService.setup();
  });

  afterAll(async () => {
    await testDbService.teardown();
  });

  describe("createDefaultChannel", () => {
    it("creates only 1 default notification channel per user", async () => {
      const { repository } = await setup();
      const userId = faker.string.uuid();
      const owner: DefaultChannelOwner = { kind: "user", userId, organizationId: null };

      await Promise.all([repository.createDefaultChannel(channelInput({ userId }), owner), repository.createDefaultChannel(channelInput({ userId }), owner)]);

      expect(await liveDefaultsOf(repository, { userId })).toHaveLength(1);
    });

    it("returns the default it creates and nothing when one already exists", async () => {
      const { repository } = await setup();
      const userId = faker.string.uuid();
      const owner: DefaultChannelOwner = { kind: "user", userId, organizationId: null };
      const channel = channelInput({ userId });

      const created = await repository.createDefaultChannel(channel, owner);
      const existing = await repository.createDefaultChannel(channelInput({ userId }), owner);

      expect(created).toEqual({ ...channel, isDefault: true });
      expect(existing).toBeUndefined();
    });

    it("creates a default notification channel if there is deleted one", async () => {
      const { repository } = await setup();
      const userId = faker.string.uuid();
      const owner: DefaultChannelOwner = { kind: "user", userId, organizationId: null };
      const channel = channelInput({ userId });

      await repository.createDefaultChannel(channel, owner);
      await repository.deleteSafelyById(channel.id!);

      const newChannel = { ...channel, id: faker.string.uuid() };
      await repository.createDefaultChannel(newChannel, owner);

      expect(await repository.findDefault(owner)).toEqual({ ...newChannel, isDefault: true });
    });

    it("stamps the default of a user with their organization", async () => {
      const { repository } = await setup();
      const userId = faker.string.uuid();
      const organizationId = faker.string.uuid();
      const channel = channelInput({ userId, organizationId });

      await repository.createDefaultChannel(channel, { kind: "user", userId, organizationId });

      expect(await repository.findDefault({ kind: "organization", organizationId })).toEqual({ ...channel, isDefault: true });
    });

    it("keeps a user's unattributed default instead of adding one for their organization", async () => {
      const { repository } = await setup();
      const userId = faker.string.uuid();
      const organizationId = faker.string.uuid();
      const unattributed = channelInput({ userId });

      await repository.createDefaultChannel(unattributed, { kind: "user", userId, organizationId: null });
      await repository.createDefaultChannel(channelInput({ userId, organizationId }), { kind: "user", userId, organizationId });

      expect(await liveDefaultsOf(repository, { userId })).toEqual([expect.objectContaining({ id: unattributed.id, organizationId: null })]);
    });

    it("creates a team's default for a member who already has the default of their personal organization", async () => {
      const { repository } = await setup();
      const userId = faker.string.uuid();
      const personalOrganizationId = faker.string.uuid();
      const teamOrganizationId = faker.string.uuid();
      const personalDefault = channelInput({ userId, organizationId: personalOrganizationId });
      const teamDefault = channelInput({ userId, organizationId: teamOrganizationId });

      await repository.createDefaultChannel(personalDefault, { kind: "user", userId, organizationId: personalOrganizationId });
      await repository.createDefaultChannel(teamDefault, { kind: "organization", organizationId: teamOrganizationId });

      expect(await liveDefaultsOf(repository, { userId })).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: personalDefault.id, organizationId: personalOrganizationId }),
          expect.objectContaining({ id: teamDefault.id, organizationId: teamOrganizationId })
        ])
      );
    });

    it("creates only 1 default notification channel per organization, whoever asks", async () => {
      const { repository } = await setup();
      const organizationId = faker.string.uuid();
      const owner: DefaultChannelOwner = { kind: "organization", organizationId };

      await Promise.all([
        repository.createDefaultChannel(channelInput({ organizationId }), owner),
        repository.createDefaultChannel(channelInput({ organizationId }), owner)
      ]);

      expect(await liveDefaultsOf(repository, { organizationId })).toHaveLength(1);
    });

    it("creates the default in the timezone it is given", async () => {
      const { repository } = await setup();
      const userId = faker.string.uuid();
      const owner: DefaultChannelOwner = { kind: "user", userId, organizationId: null };

      await repository.createDefaultChannel(channelInput({ userId, timezone: "Europe/Paris" }), owner);

      expect(await repository.findDefault(owner)).toMatchObject({ timezone: "Europe/Paris" });
    });

    it("moves the existing default to the timezone it is given instead of adding another", async () => {
      const { repository } = await setup();
      const userId = faker.string.uuid();
      const owner: DefaultChannelOwner = { kind: "user", userId, organizationId: null };
      const existingDefault = channelInput({ userId });

      await repository.createDefaultChannel(existingDefault, owner);
      await repository.createDefaultChannel(channelInput({ userId, timezone: "Asia/Tokyo" }), owner);

      expect(await liveDefaultsOf(repository, { userId })).toEqual([expect.objectContaining({ id: existingDefault.id, timezone: "Asia/Tokyo" })]);
    });

    it("keeps the timezone of the existing default when none is given", async () => {
      const { repository } = await setup();
      const userId = faker.string.uuid();
      const owner: DefaultChannelOwner = { kind: "user", userId, organizationId: null };

      await repository.createDefaultChannel(channelInput({ userId, timezone: "Europe/Paris" }), owner);
      await repository.createDefaultChannel(channelInput({ userId }), owner);

      expect(await repository.findDefault(owner)).toMatchObject({ timezone: "Europe/Paris" });
    });

    it("leaves the timezone of other channels alone", async () => {
      const { repository } = await setup();
      const userId = faker.string.uuid();
      const owner: DefaultChannelOwner = { kind: "user", userId, organizationId: null };
      const otherChannel = await repository.create({ ...channelInput({ userId, timezone: "Europe/Paris" }), isDefault: false });

      await repository.createDefaultChannel(channelInput({ userId }), owner);
      await repository.createDefaultChannel(channelInput({ userId, timezone: "Asia/Tokyo" }), owner);

      expect(await repository.findById(otherChannel.id)).toMatchObject({ timezone: "Europe/Paris" });
    });

    it("refuses a default the ability does not allow to create", async () => {
      const { repository } = await setup();
      const organizationId = faker.string.uuid();
      const ability = createMongoAbility([{ action: "create", subject: "NotificationChannel", conditions: { organizationId: faker.string.uuid() } }]);

      await expect(
        repository.accessibleBy(ability, "create").createDefaultChannel(channelInput({ organizationId }), { kind: "organization", organizationId })
      ).rejects.toThrow(ForbiddenError);
      expect(await liveDefaultsOf(repository, { organizationId })).toHaveLength(0);
    });

    it("checks the ability against a default channel whatever the input says", async () => {
      const { repository } = await setup();
      const organizationId = faker.string.uuid();
      const ability = createMongoAbility([
        { action: "create", subject: "NotificationChannel", conditions: { organizationId } },
        { action: "create", subject: "NotificationChannel", conditions: { isDefault: true }, inverted: true }
      ]);

      await expect(
        repository
          .accessibleBy(ability, "create")
          .createDefaultChannel({ ...channelInput({ organizationId }), isDefault: false }, { kind: "organization", organizationId })
      ).rejects.toThrow(ForbiddenError);
      expect(await liveDefaultsOf(repository, { organizationId })).toHaveLength(0);
    });
  });

  describe("updateLocked", () => {
    it("runs the change on the locked channel and keeps what it writes", async () => {
      const { repository } = await setup();
      const channel = await repository.create(channelInput({ addresses: ["ops@example.com"] }));

      const result = await repository.updateLocked(channel.id, async (locked, tx) => {
        await repository.updateById(channel.id, { name: "Renamed" }, tx);
        return locked.config.addresses;
      });

      expect(result).toEqual(["ops@example.com"]);
      expect((await repository.findById(channel.id))?.name).toBe("Renamed");
    });

    it("rolls back what the change wrote when it fails", async () => {
      const { repository } = await setup();
      const channel = await repository.create(channelInput({}));

      await expect(
        repository.updateLocked(channel.id, async (_, tx) => {
          await repository.updateById(channel.id, { name: "Renamed" }, tx);
          throw new Error("change failed");
        })
      ).rejects.toThrow("change failed");
      expect((await repository.findById(channel.id))?.name).toBe(channel.name);
    });

    it("runs no change for a deleted channel", async () => {
      const { repository } = await setup();
      const channel = await repository.create(channelInput({}));
      await repository.deleteSafelyById(channel.id);
      let isChanged = false;

      const result = await repository.updateLocked(channel.id, async () => {
        isChanged = true;
      });

      expect(result).toBeUndefined();
      expect(isChanged).toBe(false);
    });
  });

  describe("findAttachableById", () => {
    it("returns a channel of the alert's organization", async () => {
      const { repository } = await setup();
      const organizationId = faker.string.uuid();
      const channel = await repository.create(channelInput({ organizationId }));

      expect(await repository.findAttachableById(channel.id, { organizationId, acceptsUnattributed: false })).toMatchObject({ id: channel.id });
    });

    it("returns an unattributed channel only when the alert may notify one", async () => {
      const { repository } = await setup();
      const organizationId = faker.string.uuid();
      const channel = await repository.create(channelInput({}));

      expect(await repository.findAttachableById(channel.id, { organizationId, acceptsUnattributed: true })).toMatchObject({ id: channel.id });
      expect(await repository.findAttachableById(channel.id, { organizationId: null, acceptsUnattributed: true })).toMatchObject({ id: channel.id });
      expect(await repository.findAttachableById(channel.id, { organizationId, acceptsUnattributed: false })).toBeUndefined();
    });

    it("refuses a channel of another organization", async () => {
      const { repository } = await setup();
      const channel = await repository.create(channelInput({ organizationId: faker.string.uuid() }));

      expect(await repository.findAttachableById(channel.id, { organizationId: faker.string.uuid(), acceptsUnattributed: true })).toBeUndefined();
      expect(await repository.findAttachableById(channel.id, { organizationId: null, acceptsUnattributed: true })).toBeUndefined();
    });

    it("refuses a channel that does not exist", async () => {
      const { repository } = await setup();

      expect(await repository.findAttachableById(faker.string.uuid(), { organizationId: null, acceptsUnattributed: true })).toBeUndefined();
    });
  });

  describe("findDefault", () => {
    it("ignores defaults filed in an organization when the request names none", async () => {
      const { repository } = await setup();
      const userId = faker.string.uuid();
      const organizationId = faker.string.uuid();

      await repository.createDefaultChannel(channelInput({ userId, organizationId }), { kind: "organization", organizationId });

      expect(await repository.findDefault({ kind: "user", userId, organizationId: null })).toBeUndefined();
    });

    it("returns the unattributed default of a user within their organization", async () => {
      const { repository } = await setup();
      const userId = faker.string.uuid();
      const channel = channelInput({ userId });

      await repository.createDefaultChannel(channel, { kind: "user", userId, organizationId: null });

      expect(await repository.findDefault({ kind: "user", userId, organizationId: faker.string.uuid() })).toEqual({ ...channel, isDefault: true });
    });

    it("ignores the default a user created for another organization", async () => {
      const { repository } = await setup();
      const userId = faker.string.uuid();
      const teamOrganizationId = faker.string.uuid();

      await repository.createDefaultChannel(channelInput({ userId, organizationId: teamOrganizationId }), {
        kind: "organization",
        organizationId: teamOrganizationId
      });

      expect(await repository.findDefault({ kind: "user", userId, organizationId: faker.string.uuid() })).toBeUndefined();
    });

    it("returns the default of an organization whoever created it", async () => {
      const { repository } = await setup();
      const organizationId = faker.string.uuid();
      const channel = channelInput({ organizationId });

      await repository.createDefaultChannel(channel, { kind: "organization", organizationId });

      expect(await repository.findDefault({ kind: "organization", organizationId })).toEqual({ ...channel, isDefault: true });
    });

    it("returns undefined if no default notification channel exists for the user", async () => {
      const { repository } = await setup();

      expect(await repository.findDefault({ kind: "user", userId: faker.string.uuid(), organizationId: null })).toBeUndefined();
    });

    it("returns undefined if there is a soft deleted default notification channel", async () => {
      const { repository } = await setup();
      const userId = faker.string.uuid();
      const owner: DefaultChannelOwner = { kind: "user", userId, organizationId: null };
      const channel = channelInput({ userId });

      await repository.createDefaultChannel(channel, owner);
      await repository.deleteSafelyById(channel.id!);

      expect(await repository.findDefault(owner)).toBeUndefined();
    });
  });

  describe("releaseAddressInOrganization", () => {
    it("takes the address off every live channel of the organization, whatever its case, and keeps the other addresses", async () => {
      const { module, repository } = await setup();
      const organizationId = faker.string.uuid();
      const departed = faker.internet.email().toLowerCase();
      const teammate = faker.internet.email();
      const shared = await repository.create(channelInput({ organizationId, addresses: [teammate, departed.toUpperCase()] }));
      const untouched = await repository.create(channelInput({ organizationId, addresses: [teammate] }));

      const released = await repository.releaseAddressInOrganization({ organizationId, addressSha256: sha256Of(departed), fallbackAddresses: [] });

      expect(released).toBe(1);
      expect((await repository.findById(shared.id))?.config.addresses).toEqual([teammate]);
      expect(await addressesOf(module, untouched.id)).toEqual([teammate]);
    });

    it("hands a channel the address was alone on to the fallback addresses", async () => {
      const { repository } = await setup();
      const organizationId = faker.string.uuid();
      const departed = faker.internet.email().toLowerCase();
      const owners = [faker.internet.email(), faker.internet.email()];
      const channel = await repository.create(channelInput({ organizationId, addresses: [departed] }));

      const released = await repository.releaseAddressInOrganization({ organizationId, addressSha256: sha256Of(departed), fallbackAddresses: owners });

      expect(released).toBe(1);
      expect((await repository.findById(channel.id))?.config.addresses).toEqual(owners);
    });

    it("leaves the departed address out of the fallback addresses it hands a channel to", async () => {
      const { repository } = await setup();
      const organizationId = faker.string.uuid();
      const departed = faker.internet.email().toLowerCase();
      const owner = faker.internet.email();
      const channel = await repository.create(channelInput({ organizationId, addresses: [departed] }));

      await repository.releaseAddressInOrganization({ organizationId, addressSha256: sha256Of(departed), fallbackAddresses: [departed.toUpperCase(), owner] });

      expect((await repository.findById(channel.id))?.config.addresses).toEqual([owner]);
    });

    it("deletes a channel the address was alone on when no fallback address remains", async () => {
      const { repository } = await setup();
      const organizationId = faker.string.uuid();
      const departed = faker.internet.email().toLowerCase();
      const channel = await repository.create(channelInput({ organizationId, addresses: [departed] }));

      const released = await repository.releaseAddressInOrganization({ organizationId, addressSha256: sha256Of(departed), fallbackAddresses: [departed] });

      expect(released).toBe(1);
      expect(await repository.findById(channel.id)).toBeUndefined();
    });

    it("leaves the channels of other organizations and the deleted ones as they were", async () => {
      const { module, repository } = await setup();
      const organizationId = faker.string.uuid();
      const departed = faker.internet.email().toLowerCase();
      const otherOrganization = await repository.create(channelInput({ organizationId: faker.string.uuid(), addresses: [departed] }));
      const unattributed = await repository.create(channelInput({ addresses: [departed] }));
      const deleted = await repository.create(channelInput({ organizationId, addresses: [departed] }));
      await repository.deleteSafelyById(deleted.id);

      const released = await repository.releaseAddressInOrganization({ organizationId, addressSha256: sha256Of(departed), fallbackAddresses: [] });

      expect(released).toBe(0);
      expect(await addressesOf(module, otherOrganization.id)).toEqual([departed]);
      expect(await addressesOf(module, unattributed.id)).toEqual([departed]);
      expect(await addressesOf(module, deleted.id)).toEqual([departed]);
    });

    it("drops the departed address from the addresses waiting for confirmation on the organization's channels", async () => {
      const { module, repository } = await setup();
      const organizationId = faker.string.uuid();
      const departed = faker.internet.email().toLowerCase();
      const teammate = faker.internet.email().toLowerCase();
      const channel = await repository.create(channelInput({ organizationId, addresses: [faker.internet.email()] }));
      const otherOrganization = await repository.create(channelInput({ organizationId: faker.string.uuid(), addresses: [faker.internet.email()] }));
      const db = module.get<NodePgDatabase<typeof schema>>(DRIZZLE_PROVIDER_TOKEN);
      await db.insert(schema.NotificationChannelPendingAddress).values(
        [
          { notificationChannelId: channel.id, address: departed },
          { notificationChannelId: channel.id, address: teammate },
          { notificationChannelId: otherOrganization.id, address: departed }
        ].map(pending => ({ ...pending, tokenHash: faker.string.hexadecimal({ length: 64, prefix: "" }) }))
      );

      await repository.releaseAddressInOrganization({ organizationId, addressSha256: sha256Of(departed), fallbackAddresses: [] });

      const pendingAddresses = await db
        .select({
          notificationChannelId: schema.NotificationChannelPendingAddress.notificationChannelId,
          address: schema.NotificationChannelPendingAddress.address
        })
        .from(schema.NotificationChannelPendingAddress)
        .where(inArray(schema.NotificationChannelPendingAddress.notificationChannelId, [channel.id, otherOrganization.id]));
      expect(pendingAddresses).toEqual(
        expect.arrayContaining([
          { notificationChannelId: channel.id, address: teammate },
          { notificationChannelId: otherOrganization.id, address: departed }
        ])
      );
      expect(pendingAddresses).toHaveLength(2);
    });

    function sha256Of(address: string) {
      return createHash("sha256").update(address).digest("hex");
    }

    async function addressesOf(module: TestingModule, id: string) {
      const [channel] = await module
        .get<NodePgDatabase<typeof schema>>(DRIZZLE_PROVIDER_TOKEN)
        .select({ config: schema.NotificationChannel.config })
        .from(schema.NotificationChannel)
        .where(eq(schema.NotificationChannel.id, id));

      return notificationChannelConfigSchema.parse(channel.config).addresses;
    }
  });

  function channelInput(input: { userId?: string; organizationId?: string; addresses?: string[]; timezone?: string }): NotificationChannelInput {
    const { addresses, ...overrides } = input;
    const { isDefault, ...channel } = generateNotificationChannel({
      ...overrides,
      organizationId: overrides.organizationId ?? null,
      ...(addresses && { config: { addresses } })
    });
    return channel;
  }

  async function liveDefaultsOf(repository: NotificationChannelRepository, owner: { userId?: string; organizationId?: string }) {
    const { data } = await repository.paginate({ limit: 100, userId: owner.userId });
    return data.filter(channel => channel.isDefault && (!owner.organizationId || channel.organizationId === owner.organizationId));
  }

  let testModule: TestingModule | undefined;
  afterEach(async () => {
    await testModule?.get(DRIZZLE_PROVIDER_TOKEN).session.client.end();
    await testModule?.close();
  });

  async function setup() {
    const module: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true }), ...register(schema)],
      providers: [NotificationChannelRepository]
    }).compile();
    testModule = module;

    return { module, repository: module.get(NotificationChannelRepository) };
  }
});
