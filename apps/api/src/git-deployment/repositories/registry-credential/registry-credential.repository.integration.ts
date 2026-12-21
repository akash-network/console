import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { container } from "tsyringe";

import type { ApiPgDatabase } from "@src/core";
import { POSTGRES_DB, resolveTable } from "@src/core";
import { TxService } from "@src/core/services/tx/tx.service";
import { RegistryCredentialRepository } from "./registry-credential.repository";

import { seedApp, seedRegistryCredential } from "@test/seeders/db/git-deployment.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";

describe(RegistryCredentialRepository.name, () => {
  describe("create", () => {
    it("stores a credential that is not revoked and returns it", async () => {
      const { repository, app, findCredential } = await setup();
      const secretHash = faker.string.hexadecimal({ length: 64, casing: "lower", prefix: "" });

      const credential = await repository.create({ appId: app.id, secretHash });

      expect(credential).toEqual({ id: expect.any(String), appId: app.id, secretHash, createdAt: expect.any(Date), revokedAt: null });
      expect(await findCredential(credential.id)).toEqual(credential);
    });

    it("forgets a credential created in a transaction that rolled back", async () => {
      const { repository, app, findCredential } = await setup();
      let createdId = "";

      await expect(
        container.resolve(TxService).transaction(async () => {
          createdId = (await repository.create({ appId: app.id, secretHash: "a".repeat(64) })).id;
          throw new Error("The deployment could not be updated");
        })
      ).rejects.toThrow("The deployment could not be updated");

      expect(await findCredential(createdId)).toBeUndefined();
    });
  });

  describe("findById", () => {
    it("returns the credential, revoked or not", async () => {
      const { repository, app } = await setup();
      const active = await seedRegistryCredential({ appId: app.id });
      const revoked = await seedRegistryCredential({ appId: app.id, revokedAt: new Date() });

      expect(await repository.findById(active.id)).toEqual(active);
      expect(await repository.findById(revoked.id)).toEqual(revoked);
    });

    it("returns undefined for an unknown credential", async () => {
      const { repository } = await setup();

      expect(await repository.findById(faker.string.uuid())).toBeUndefined();
    });
  });

  describe("revoke", () => {
    it("revokes the credential and leaves the App's others alone", async () => {
      const { repository, app, findCredential } = await setup();
      const credential = await seedRegistryCredential({ appId: app.id });
      const sibling = await seedRegistryCredential({ appId: app.id });

      await repository.revoke(credential.id);

      expect(await findCredential(credential.id)).toMatchObject({ revokedAt: expect.any(Date) });
      expect(await findCredential(sibling.id)).toEqual(sibling);
    });

    it("keeps the time a credential was first revoked", async () => {
      const { repository, app, findCredential } = await setup();
      const revokedAt = new Date("2026-12-01T00:00:00.000Z");
      const credential = await seedRegistryCredential({ appId: app.id, revokedAt });

      await repository.revoke(credential.id);

      expect(await findCredential(credential.id)).toMatchObject({ revokedAt });
    });
  });

  describe("revokeAllOfAppExcept", () => {
    it("revokes every credential of the App but the one kept, and leaves other Apps' credentials alone", async () => {
      const { repository, app, otherApp, findCredential } = await setup();
      const older = await seedRegistryCredential({ appId: app.id, createdAt: new Date("2026-12-01T00:00:00.000Z") });
      const kept = await seedRegistryCredential({ appId: app.id, createdAt: new Date("2026-12-02T00:00:00.000Z") });
      const newer = await seedRegistryCredential({ appId: app.id, createdAt: new Date("2026-12-03T00:00:00.000Z") });
      const otherAppsCredential = await seedRegistryCredential({ appId: otherApp.id });

      await repository.revokeAllOfAppExcept(app.id, kept.id);

      expect(await findCredential(older.id)).toMatchObject({ revokedAt: expect.any(Date) });
      expect(await findCredential(newer.id)).toMatchObject({ revokedAt: expect.any(Date) });
      expect(await findCredential(kept.id)).toEqual(kept);
      expect(await findCredential(otherAppsCredential.id)).toEqual(otherAppsCredential);
    });

    it("keeps the time a credential was first revoked", async () => {
      const { repository, app, findCredential } = await setup();
      const revokedAt = new Date("2026-12-02T00:00:00.000Z");
      const older = await seedRegistryCredential({ appId: app.id, revokedAt });
      const kept = await seedRegistryCredential({ appId: app.id });

      await repository.revokeAllOfAppExcept(app.id, kept.id);

      expect(await findCredential(older.id)).toMatchObject({ revokedAt });
    });
  });

  it("deletes an App's credentials along with the App", async () => {
    const { app, findCredential, deleteApp } = await setup();
    const credential = await seedRegistryCredential({ appId: app.id });

    await deleteApp(app.id);

    expect(await findCredential(credential.id)).toBeUndefined();
  });

  async function setup() {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const credentialsTable = resolveTable("RegistryCredentials");
    const appsTable = resolveTable("Apps");
    const { user, organization } = await seedOrganizationWithOwner();
    const app = await seedApp({ organizationId: organization.id, userId: user.id });
    const otherApp = await seedApp({ organizationId: organization.id, userId: user.id });

    async function findCredential(id: string) {
      const [credential] = await db.select().from(credentialsTable).where(eq(credentialsTable.id, id));

      return credential;
    }

    async function deleteApp(id: string) {
      await db.delete(appsTable).where(eq(appsTable.id, id));
    }

    return { repository: container.resolve(RegistryCredentialRepository), app, otherApp, findCredential, deleteApp };
  }
});
