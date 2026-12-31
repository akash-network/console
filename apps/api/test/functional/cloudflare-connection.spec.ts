import { faker } from "@faker-js/faker";
import { eq } from "drizzle-orm";
import nock from "nock";
import { container } from "tsyringe";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { ApiKeyRepository } from "@src/auth/repositories/api-key/api-key.repository";
import { ApiKeyGeneratorService } from "@src/auth/services/api-key/api-key-generator.service";
import { UserAuthTokenService } from "@src/auth/services/user-auth-token/user-auth-token.service";
import type { ApiPgDatabase } from "@src/core";
import { POSTGRES_DB, resolveTable } from "@src/core";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { OrganizationRole } from "@src/organization/model-schemas/organization-member/organization-member.schema";
import { app } from "@src/rest-app";
import { SECRET_UNREADABLE_ERROR_CODE } from "@src/secret/config/secret-at-rest.config";
import { SecretCipherService } from "@src/secret/services/secret-cipher/secret-cipher.service";

import { registerFakeSdlSecretsKms, warmSealingKeyAsBootWould } from "@test/mocks/sdl-secrets-kms.mock";
import { seedOrganizationMember, seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { seedUser } from "@test/seeders/db/user-with-wallet.seeder";

const PATH = "/v1/cloudflare-connection";
const CLOUDFLARE_URL = "https://api.cloudflare.com";

registerFakeSdlSecretsKms();

const ACCOUNT_ID = "fedcba9876543210fedcba9876543210";

describe("Cloudflare connection", () => {
  const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);

  beforeAll(async () => {
    await warmSealingKeyAsBootWould();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    nock.cleanAll();
  });

  afterAll(async () => {
    await container.dispose();
  });

  it("connects, shows the domains and disconnects, without ever returning the token", async () => {
    const { owner, zone, token } = await setup();

    expect(await (await call("GET", owner)).json()).toEqual({ data: null });

    interceptCloudflare({ token, zones: [zone] });
    const connected = await call("PUT", owner, { token });
    const found = await call("GET", owner);
    const bodies = [await connected.text(), await found.text()];

    expect([connected.status, found.status]).toEqual([200, 200]);
    expect(JSON.parse(bodies[1])).toEqual({ data: { domains: [zone.name], connectedAt: expect.any(String), tokenExpiresAt: null } });
    expect(bodies.join()).not.toContain(token);

    expect((await call("DELETE", owner)).status).toBe(204);
    expect(await (await call("GET", owner)).json()).toEqual({ data: null });
    expect(await findRows(owner.organizationId)).toEqual([]);
  });

  it("stores the token encrypted so that it opens only for this organization and this use", async () => {
    const { owner, otherOwner, zone, token } = await setup();
    interceptCloudflare({ token, zones: [zone] });
    await call("PUT", owner, { token });

    const [{ sealedToken }] = await findRows(owner.organizationId);
    const { organizationId } = owner;
    const openedAs = (organization: string, binding: Record<string, string>) =>
      container
        .resolve(ExecutionContextService)
        .runWithContext(async () => await container.resolve(SecretCipherService).decrypt({ organizationId: organization }, sealedToken, binding));

    expect(sealedToken).not.toContain(token);
    expect(await openedAs(organizationId, { org: organizationId, purpose: "cloudflare_token" })).toBe(token);
    await expect(openedAs(organizationId, { org: organizationId, dseq: "1" })).rejects.toMatchObject({ errorCode: SECRET_UNREADABLE_ERROR_CODE });
    await expect(openedAs(otherOwner.organizationId, { org: otherOwner.organizationId, purpose: "cloudflare_token" })).rejects.toMatchObject({
      errorCode: SECRET_UNREADABLE_ERROR_CODE
    });
  });

  it("replaces the earlier connection when connecting again", async () => {
    const { owner, zone, token } = await setup();
    interceptCloudflare({ token, zones: [zone] });
    await call("PUT", owner, { token });
    const [before] = await findRows(owner.organizationId);
    const next = { token: aToken(), zones: [aZone()] };
    interceptCloudflare(next);

    expect(await (await call("PUT", owner, { token: next.token })).json()).toMatchObject({ data: { domains: [next.zones[0].name] } });

    const rows = await findRows(owner.organizationId);
    expect(rows).toHaveLength(1);
    expect(rows[0].sealedToken).not.toBe(before.sealedToken);
  });

  it("connects with a token the Cloudflare account owns", async () => {
    const { owner, zone } = await setup();
    const token = `cfat_${faker.string.alphanumeric(48)}`;
    interceptCloudflare({ token, zones: [zone] });

    expect(await (await call("PUT", owner, { token })).json()).toMatchObject({ data: { domains: [zone.name] } });
  });

  it("keeps the earlier connection when Cloudflare refuses the new token", async () => {
    const { owner, zone, token } = await setup();
    interceptCloudflare({ token, zones: [zone] });
    await call("PUT", owner, { token });
    nock(CLOUDFLARE_URL).get("/client/v4/zones").query(true).reply(401, { success: false });

    expect((await call("PUT", owner, { token: aToken() })).status).toBe(422);
    expect(await (await call("GET", owner)).json()).toMatchObject({ data: { domains: [zone.name] } });
  });

  it.each<OrganizationRole>(["member", "billing", "viewer"])("refuses the %s role, sending the token nowhere", async role => {
    const { owner, seedMember, token } = await setup();
    const caller = { ...owner, headers: await seedMember(role) };

    const responses = [await call("GET", caller), await call("PUT", caller, { token }), await call("DELETE", caller)];

    expect(responses.map(response => response.status)).toEqual([403, 403, 403]);
  });

  it("lets an admin manage it", async () => {
    const { owner, seedMember, token, zone } = await setup();
    const caller = { ...owner, headers: await seedMember("admin") };
    interceptCloudflare({ token, zones: [zone] });

    expect((await call("PUT", caller, { token })).status).toBe(200);
    expect((await call("DELETE", caller)).status).toBe(204);
  });

  it("refuses an owner's API key", async () => {
    const { owner, token } = await setup();
    const caller = { ...owner, headers: { "x-api-key": await seedApiKey(owner) } };

    const responses = [await call("GET", caller), await call("PUT", caller, { token }), await call("DELETE", caller)];

    expect(responses.map(response => response.status)).toEqual([403, 403, 403]);
    expect(await responses[1].json()).toMatchObject({ code: "session_required" });
  });

  it("keeps organizations apart", async () => {
    const { owner, otherOwner, zone, token } = await setup();
    interceptCloudflare({ token, zones: [zone] });
    await call("PUT", owner, { token });

    expect(await (await call("GET", otherOwner)).json()).toEqual({ data: null });
    expect((await call("DELETE", otherOwner)).status).toBe(204);
    expect(await findRows(owner.organizationId)).toHaveLength(1);
  });

  it("doesn't echo a malformed token back", async () => {
    const { owner } = await setup();
    const malformed = `not a token ${faker.string.alphanumeric(30)}`;

    const response = await call("PUT", owner, { token: malformed });

    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(malformed);
  });

  it("answers like an unknown path while the flag is off", async () => {
    const { owner, token } = await setup({ isFlagOn: false });

    const responses = [await call("GET", owner), await call("PUT", owner, { token }), await call("DELETE", owner)];

    expect(responses.map(response => response.status)).toEqual([404, 404, 404]);
  });

  type Caller = { headers: Record<string, string>; organizationId: string; userId: string };

  async function call(method: "GET" | "PUT" | "DELETE", { headers }: Caller, data?: { token: string }) {
    return await app.request(PATH, {
      method,
      headers: { ...headers, ...(data && { "Content-Type": "application/json" }) },
      body: data && JSON.stringify({ data })
    });
  }

  function interceptCloudflare({ token, zones }: { token: string; zones: { id: string; name: string }[] }) {
    const cloudflare = nock(CLOUDFLARE_URL, { reqheaders: { authorization: `Bearer ${token}` } });
    cloudflare
      .get(token.startsWith("cfat_") ? `/client/v4/accounts/${ACCOUNT_ID}/tokens/verify` : "/client/v4/user/tokens/verify")
      .reply(200, { result: { status: "active" } });
    cloudflare
      .get("/client/v4/zones")
      .query(true)
      .reply(200, { result: zones.map(zone => ({ ...zone, account: { id: ACCOUNT_ID } })), result_info: { total_count: zones.length } });
    zones.forEach(({ id }) => cloudflare.get(`/client/v4/zones/${id}/dns_records`).query(true).reply(200, { result: [] }));
  }

  async function findRows(organizationId: string) {
    const table = resolveTable("CloudflareConnections");

    return await db.select().from(table).where(eq(table.organizationId, organizationId));
  }

  async function seedApiKey({ userId, organizationId }: Caller) {
    const generator = container.resolve(ApiKeyGeneratorService);
    const apiKey = generator.generateApiKey();
    await container.resolve(ApiKeyRepository).create({
      userId,
      organizationId,
      hashedKey: generator.hashApiKeySha256(apiKey),
      keyFormat: generator.obfuscateApiKey(apiKey),
      name: "ci"
    });

    return apiKey;
  }

  function aToken() {
    return `cfut_${faker.string.alphanumeric(48)}`;
  }

  function aZone() {
    return { id: faker.string.hexadecimal({ length: 32, casing: "lower", prefix: "" }), name: `${faker.string.alpha({ length: 12, casing: "lower" })}.com` };
  }

  async function setup(input: { isFlagOn?: boolean } = {}) {
    const auth0IdByBearer = new Map<string, string>();
    vi.spyOn(container.resolve(UserAuthTokenService), "getValidUserId").mockImplementation(
      async header => auth0IdByBearer.get(header.replace(/^Bearer +/i, "")) ?? null
    );
    vi.spyOn(container.resolve(FeatureFlagsService), "isEnabled").mockImplementation(
      flag => flag !== FeatureFlags.DEPLOYMENT_FAILOVER || (input.isFlagOn ?? true)
    );
    const signIn = (auth0Id: string, organizationId: string) => {
      const bearer = faker.string.alphanumeric(40);
      auth0IdByBearer.set(bearer, auth0Id);
      return { authorization: `Bearer ${bearer}`, "x-organization-id": organizationId };
    };
    const seedOwner = async (): Promise<Caller> => {
      const auth0Id = `auth0|${faker.string.alphanumeric(24)}`;
      const { user, organization } = await seedOrganizationWithOwner({ user: { userId: auth0Id } });
      return { headers: signIn(auth0Id, organization.id), organizationId: organization.id, userId: user.id };
    };
    const [owner, otherOwner] = [await seedOwner(), await seedOwner()];
    const seedMember = async (role: OrganizationRole) => {
      const auth0Id = `auth0|${faker.string.alphanumeric(24)}`;
      const user = await seedUser({ userId: auth0Id });
      await seedOrganizationMember({ organizationId: owner.organizationId, userId: user.id, role });
      return signIn(auth0Id, owner.organizationId);
    };

    return { owner, otherOwner, seedMember, token: aToken(), zone: aZone() };
  }
});
