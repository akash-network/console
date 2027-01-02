import { faker } from "@faker-js/faker";
import { eq } from "drizzle-orm";
import nock from "nock";
import { createHash } from "node:crypto";
import { container } from "tsyringe";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { ApiKeyRepository } from "@src/auth/repositories/api-key/api-key.repository";
import { ApiKeyGeneratorService } from "@src/auth/services/api-key/api-key-generator.service";
import { UserAuthTokenService } from "@src/auth/services/user-auth-token/user-auth-token.service";
import { CLOUDFLARE_CONFIG } from "@src/cloudflare/providers/config.provider";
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
const AUTHORIZATION_PATH = `${PATH}/authorization`;
const DOMAINS_PATH = `${PATH}/domains`;
const CLOUDFLARE_DASHBOARD_URL = "https://dash.cloudflare.com";
const CLOUDFLARE_URL = "https://api.cloudflare.com";

registerFakeSdlSecretsKms();

const ACCOUNT_ID = "fedcba9876543210fedcba9876543210";

describe("Cloudflare connection", () => {
  const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);

  beforeAll(async () => {
    Object.assign(container.resolve(CLOUDFLARE_CONFIG), { CLOUDFLARE_OAUTH_CLIENT_ID: "client-id", CLOUDFLARE_OAUTH_CLIENT_SECRET: "client-secret" });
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

    expect(await (await call("GET", owner)).json()).toEqual({ data: null, meta: { canAuthorize: true } });

    interceptCloudflare({ token, zones: [zone] });
    const connected = await call("PUT", owner, { token });
    const found = await call("GET", owner);
    const bodies = [await connected.text(), await found.text()];

    expect([connected.status, found.status]).toEqual([200, 200]);
    expect(JSON.parse(bodies[1])).toEqual({
      data: { method: "api_token", domains: [zone.name], needsReconnecting: false, connectedAt: expect.any(String), tokenExpiresAt: null },
      meta: { canAuthorize: true }
    });
    expect(bodies.join()).not.toContain(token);

    expect((await call("DELETE", owner)).status).toBe(204);
    expect(await (await call("GET", owner)).json()).toMatchObject({ data: null });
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

    expect(await (await call("GET", otherOwner)).json()).toMatchObject({ data: null });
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

  describe("authorizing Console on Cloudflare", () => {
    it("connects without a domain to update, never returning or storing a token in the clear", async () => {
      const { owner, zone } = await setup();
      const { state, codeChallenge } = await startAuthorizing(owner);
      const exchange = interceptAuthorization({ zones: [zone] });

      const response = await completeAuthorizing(owner, { state });
      const body = await response.text();

      expect(response.status).toBe(200);
      expect(JSON.parse(body)).toEqual({
        data: { method: "authorization", domains: [], needsReconnecting: false, connectedAt: expect.any(String), tokenExpiresAt: null }
      });
      expect(exchange.sent).toMatchObject({ grant_type: "authorization_code", code: "one-time-code" });
      expect(createHash("sha256").update(exchange.sent.code_verifier).digest("base64url")).toBe(codeChallenge);
      expect(state).not.toContain(exchange.sent.code_verifier);
      expect(`${body}${JSON.stringify(await findRows(owner.organizationId))}`).not.toMatch(/access-1|refresh-1/);
    });

    it("keeps the domains that were connected before and are still in the account", async () => {
      const { owner, zone, token } = await setup();
      interceptCloudflare({ token, zones: [zone, aZone()] });
      await call("PUT", owner, { token });
      const { state } = await startAuthorizing(owner);
      interceptAuthorization({ zones: [aZone(), zone] });

      expect(await (await completeAuthorizing(owner, { state })).json()).toMatchObject({ data: { method: "authorization", domains: [zone.name] } });
    });

    it("gives up the authorization on Cloudflare when disconnecting", async () => {
      const { owner, zone } = await setup();
      const { state } = await startAuthorizing(owner);
      interceptAuthorization({ zones: [zone] });
      await completeAuthorizing(owner, { state });
      const revoke = nock(CLOUDFLARE_DASHBOARD_URL).post("/oauth2/revoke", { token: "refresh-1", token_type_hint: "refresh_token" }).reply(200);

      expect((await call("DELETE", owner)).status).toBe(204);

      expect(revoke.isDone()).toBe(true);
      expect(await findRows(owner.organizationId)).toEqual([]);
    });

    it("completes only for the person and the organization that started it", async () => {
      const { owner, otherOwner, seedMember } = await setup();
      const admin = { ...owner, headers: await seedMember("admin") };
      const { state } = await startAuthorizing(owner);

      const responses = [
        await completeAuthorizing(admin, { state }),
        await completeAuthorizing(otherOwner, { state }),
        await completeAuthorizing(otherOwner, { state: state.replace(owner.organizationId, otherOwner.organizationId) }),
        await completeAuthorizing(owner, { state: `${state.slice(0, -4)}AAAA` })
      ];

      expect(responses.map(response => response.status)).toEqual([400, 400, 400, 400]);
      expect(await responses[0].json()).toMatchObject({ code: "cloudflare_authorization_expired" });
      expect([...(await findRows(owner.organizationId)), ...(await findRows(otherOwner.organizationId))]).toEqual([]);
    });

    it("refuses members and API keys", async () => {
      const { owner, seedMember } = await setup();
      const member = { ...owner, headers: await seedMember("member") };
      const apiKey = { ...owner, headers: { "x-api-key": await seedApiKey(owner) } };
      const { state } = await startAuthorizing(owner);

      const responses = [
        await request("POST", AUTHORIZATION_PATH, member),
        await completeAuthorizing(member, { state }),
        await request("POST", AUTHORIZATION_PATH, apiKey),
        await completeAuthorizing(apiKey, { state })
      ];

      expect(responses.map(response => response.status)).toEqual([403, 403, 403, 403]);
    });

    it("answers like an unknown path while the flag is off", async () => {
      const { owner } = await setup({ isFlagOn: false });

      expect((await request("POST", AUTHORIZATION_PATH, owner)).status).toBe(404);
      expect((await completeAuthorizing(owner, { state: "state" })).status).toBe(404);
    });
  });

  describe("choosing domains", () => {
    it("lists what the authorization reaches and connects only what is chosen", async () => {
      const { owner } = await setup();
      const [chosen, other] = [aZone(), aZone()];
      await authorize(owner, [chosen, other]);
      const reached = nock(CLOUDFLARE_URL, { reqheaders: { authorization: "Bearer access-1" } });
      interceptZones(reached, [chosen, other]);
      interceptZones(reached, [chosen, other]);
      reached.get(`/client/v4/zones/${chosen.id}/dns_records`).query(true).reply(200, { result: [] });

      const listed = await request("GET", DOMAINS_PATH, owner);
      const saved = await request("PUT", DOMAINS_PATH, owner, { domains: [chosen.name.toUpperCase()] });

      expect(await listed.json()).toEqual({ data: { domains: [chosen.name, other.name].sort() } });
      expect(saved.status).toBe(200);
      expect(await saved.json()).toMatchObject({ data: { method: "authorization", domains: [chosen.name] } });
      expect((await findRows(owner.organizationId))[0].zones).toEqual([chosen]);
    });

    it("refuses a domain the authorization doesn't reach", async () => {
      const { owner } = await setup();
      const zone = aZone();
      await authorize(owner, [zone]);
      const reached = nock(CLOUDFLARE_URL);
      interceptZones(reached, [zone]);
      reached.get(`/client/v4/zones/${zone.id}/dns_records`).query(true).reply(200, { result: [] });

      expect((await request("PUT", DOMAINS_PATH, owner, { domains: [zone.name, "someone-elses.com"] })).status).toBe(422);
      expect((await findRows(owner.organizationId))[0].zones).toEqual([]);
    });

    it("refuses members, API keys and other organizations", async () => {
      const { owner, otherOwner, seedMember } = await setup();
      const zone = aZone();
      await authorize(owner, [zone]);
      const member = { ...owner, headers: await seedMember("member") };
      const apiKey = { ...owner, headers: { "x-api-key": await seedApiKey(owner) } };
      const statusesOf = async (caller: Caller) => [
        (await request("GET", DOMAINS_PATH, caller)).status,
        (await request("PUT", DOMAINS_PATH, caller, { domains: [zone.name] })).status
      ];

      expect(await statusesOf(member)).toEqual([403, 403]);
      expect(await statusesOf(apiKey)).toEqual([403, 403]);
      expect(await statusesOf(otherOwner)).toEqual([404, 404]);
      expect((await findRows(owner.organizationId))[0].zones).toEqual([]);
    });
  });

  async function authorize(caller: Caller, zones: { id: string; name: string }[]) {
    const { state } = await startAuthorizing(caller);
    interceptAuthorization({ zones });
    expect((await completeAuthorizing(caller, { state })).status).toBe(200);
  }

  async function startAuthorizing(caller: Caller) {
    const response = await request("POST", AUTHORIZATION_PATH, caller);
    expect(response.status).toBe(201);
    const { searchParams } = new URL(((await response.json()) as { data: { url: string } }).data.url);

    return { state: searchParams.get("state")!, codeChallenge: searchParams.get("code_challenge") };
  }

  async function completeAuthorizing(caller: Caller, { state }: { state: string }) {
    return await request("PUT", AUTHORIZATION_PATH, caller, { code: "one-time-code", state });
  }

  function interceptAuthorization({ zones }: { zones: { id: string; name: string }[] }) {
    const exchange: { sent: Record<string, string> } = { sent: {} };
    nock(CLOUDFLARE_DASHBOARD_URL)
      .post("/oauth2/token", body => {
        exchange.sent = body;
        return true;
      })
      .reply(200, { access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600 });
    interceptZones(nock(CLOUDFLARE_URL, { reqheaders: { authorization: "Bearer access-1" } }), zones);

    return exchange;
  }

  type Caller = { headers: Record<string, string>; organizationId: string; userId: string };

  async function call(method: "GET" | "PUT" | "DELETE", caller: Caller, data?: { token: string }) {
    return await request(method, PATH, caller, data);
  }

  async function request(method: string, path: string, { headers }: Caller, data?: object) {
    return await app.request(path, {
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
    interceptZones(cloudflare, zones);
    zones.forEach(({ id }) => cloudflare.get(`/client/v4/zones/${id}/dns_records`).query(true).reply(200, { result: [] }));
  }

  function interceptZones(cloudflare: nock.Scope, zones: { id: string; name: string }[]) {
    cloudflare
      .get("/client/v4/zones")
      .query(true)
      .reply(200, { result: zones.map(zone => ({ ...zone, account: { id: ACCOUNT_ID } })), result_info: { total_count: zones.length } });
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
