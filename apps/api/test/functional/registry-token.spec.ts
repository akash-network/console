import { faker } from "@faker-js/faker";
import { serve, type ServerType } from "@hono/node-server";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { decodeProtectedHeader, jwtVerify } from "jose";
import { container } from "tsyringe";

import type { ApiPgDatabase } from "@src/core";
import { POSTGRES_DB, resolveTable } from "@src/core";
import { mintRegistrySecret } from "@src/git-deployment/lib/registry-secret/registry-secret";
import { app, initDb } from "@src/rest-app";

import { seedApp, seedAppBuild, seedRegistryCredential } from "@test/seeders/db/git-deployment.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { seedOrganizationWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { createDeployment } from "@test/seeders/deployment.seeder";
import { createSelfSignedCertificate } from "@test/services/self-signed-certificate";

const REGISTRY_HOST = "registry.registry-token.test";
const SERVICE = "registry.registry-token.test";
const ISSUER = "console-api-functional";
const OPERATOR_USERNAME = "functional-pusher";
const OPERATOR_PASSWORD = faker.string.alphanumeric(32);
const RETIRED_SHARED_USERNAME = "console-builder";
const RETIRED_SHARED_PASSWORD = faker.string.alphanumeric(32);
const CLOSED_AT_HEIGHT = 5_000_000;
const signing = createSelfSignedCertificate({ commonName: ISSUER });

describe("Registry token", () => {
  let server: ServerType;
  let apiUrl: string;

  beforeAll(async () => {
    Object.assign(process.env, {
      GIT_DEPLOYMENTS_REGISTRY_HOST: REGISTRY_HOST,
      GIT_DEPLOYMENTS_REGISTRY_OPERATOR_USERNAME: OPERATOR_USERNAME,
      GIT_DEPLOYMENTS_REGISTRY_OPERATOR_PASSWORD: OPERATOR_PASSWORD,
      GIT_DEPLOYMENTS_REGISTRY_USERNAME: RETIRED_SHARED_USERNAME,
      GIT_DEPLOYMENTS_REGISTRY_PASSWORD: RETIRED_SHARED_PASSWORD,
      GIT_DEPLOYMENTS_RUN_IMAGE: `${REGISTRY_HOST}/base/heroku-24:24`,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_PRIVATE_KEY: signing.privateKeyPem,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_CERTIFICATE: signing.certificatePem,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_SERVICE: SERVICE,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_ISSUER: ISSUER
    });
    await initDb();
    ({ server, url: apiUrl } = await startApiServer());
  });

  afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
  });

  describe("GET /v1/registry/token", () => {
    it("exchanges a building build's credential for a token on its App and the run image, signed with the registry's certificate", async () => {
      const { seedBuildingBuild, requestToken } = await setup();
      const { build, secret } = await seedBuildingBuild();

      const response = await requestToken({
        username: `build_${build.id}`,
        password: secret,
        scopes: [`repository:apps/${build.appId}:push,pull`, "repository:base/heroku-24:pull", `repository:apps/${faker.string.uuid()}:pull`]
      });
      const body = (await response.json()) as { token: string; access_token: string; expires_in: number; issued_at: string };
      const { payload } = await jwtVerify(body.token, signing.publicKey, { issuer: ISSUER, audience: SERVICE });

      expect(response.status).toBe(200);
      expect(body).toEqual({ token: body.token, access_token: body.token, expires_in: 300, issued_at: expect.any(String) });
      expect(decodeProtectedHeader(body.token).x5c).toEqual([signing.certificateDer.toString("base64")]);
      expect(payload).toMatchObject({
        sub: `build_${build.id}`,
        access: [
          { type: "repository", name: `apps/${build.appId}`, actions: ["pull", "push"] },
          { type: "repository", name: "base/heroku-24", actions: ["pull"] }
        ]
      });
    });

    it("refuses the credential of a build that has finished", async () => {
      const { seedBuildingBuild, requestToken } = await setup();
      const { build, secret } = await seedBuildingBuild({ status: "ready" });

      const response = await requestToken({ username: `build_${build.id}`, password: secret, scopes: [`repository:apps/${build.appId}:pull`] });

      await expectRefused(response);
    });

    it("exchanges an App's pull credential for a pull-only token on that App", async () => {
      const { seedPullCredential, requestToken } = await setup();
      const { credential, secret } = await seedPullCredential();

      const response = await requestToken({ username: `pull_${credential.id}`, password: secret, scopes: [`repository:apps/${credential.appId}:push,pull`] });
      const { payload } = await jwtVerify(((await response.json()) as { token: string }).token, signing.publicKey);

      expect(response.status).toBe(200);
      expect(payload).toMatchObject({ sub: `pull_${credential.id}`, access: [{ type: "repository", name: `apps/${credential.appId}`, actions: ["pull"] }] });
    });

    it("exchanges the pull credential of an App whose production deployment is not indexed yet", async () => {
      const { seedPullCredential, requestToken } = await setup();
      const { credential, secret } = await seedPullCredential();

      const response = await requestToken({ username: `pull_${credential.id}`, password: secret, scopes: [`repository:apps/${credential.appId}:pull`] });

      expect(response.status).toBe(200);
    });

    it("exchanges the pull credential of an App whose production deployment is open on chain", async () => {
      const { seedPullCredential, requestToken, indexProductionDeployment } = await setup();
      const { credential, secret } = await seedPullCredential();
      await indexProductionDeployment({ closedHeight: undefined });

      const response = await requestToken({ username: `pull_${credential.id}`, password: secret, scopes: [`repository:apps/${credential.appId}:pull`] });

      expect(response.status).toBe(200);
    });

    it("refuses the pull credential of an App whose production deployment closed on chain, and revokes it so the chain is not read again", async () => {
      const { seedPullCredential, requestToken, indexProductionDeployment, findCredential } = await setup();
      const { credential, secret } = await seedPullCredential();
      const deployment = await indexProductionDeployment({ closedHeight: CLOSED_AT_HEIGHT });

      await expectRefused(await requestToken({ username: `pull_${credential.id}`, password: secret, scopes: [`repository:apps/${credential.appId}:pull`] }));
      await deployment.destroy();

      expect((await findCredential(credential.id)).revokedAt).toEqual(expect.any(Date));
      await expectRefused(await requestToken({ username: `pull_${credential.id}`, password: secret, scopes: [`repository:apps/${credential.appId}:pull`] }));
    });

    it("refuses the pull credential of an App that has no production deployment", async () => {
      const { seedPullCredential, requestToken, findCredential } = await setup({ productionDeploymentRef: null });
      const { credential, secret } = await seedPullCredential();

      await expectRefused(await requestToken({ username: `pull_${credential.id}`, password: secret, scopes: [`repository:apps/${credential.appId}:pull`] }));
      expect((await findCredential(credential.id)).revokedAt).toBeNull();
    });

    it("refuses a revoked pull credential", async () => {
      const { seedPullCredential, requestToken } = await setup();
      const { credential, secret } = await seedPullCredential({ revokedAt: new Date() });

      await expectRefused(await requestToken({ username: `pull_${credential.id}`, password: secret, scopes: [] }));
    });

    it("exchanges the operator credential for push and pull on base images only, never on an App nor the catalog", async () => {
      const { requestToken } = await setup();
      const appId = faker.string.uuid();

      const response = await requestToken({
        username: OPERATOR_USERNAME,
        password: OPERATOR_PASSWORD,
        scopes: [`repository:apps/${appId}:push,pull`, "repository:base/heroku-24:push,pull", "registry:catalog:*"]
      });
      const { payload } = await jwtVerify(((await response.json()) as { token: string }).token, signing.publicKey);

      expect(response.status).toBe(200);
      expect(payload).toMatchObject({ sub: OPERATOR_USERNAME, access: [{ type: "repository", name: "base/heroku-24", actions: ["pull", "push"] }] });
    });

    it("answers a login, which asks for no scope, with a token granting nothing", async () => {
      const { requestToken } = await setup();

      const response = await requestToken({ username: OPERATOR_USERNAME, password: OPERATOR_PASSWORD, scopes: [] });
      const { payload } = await jwtVerify(((await response.json()) as { token: string }).token, signing.publicKey);

      expect(response.status).toBe(200);
      expect(payload.access).toEqual([]);
    });

    it("refuses the retired shared credential, which old SDLs still hold", async () => {
      const { requestToken } = await setup();

      await expectRefused(
        await requestToken({ username: RETIRED_SHARED_USERNAME, password: RETIRED_SHARED_PASSWORD, scopes: ["repository:base/heroku-24:push,pull"] })
      );
    });

    it("refuses a request without credentials", async () => {
      await expectRefused(await fetch(`${apiUrl}/v1/registry/token?service=${SERVICE}`));
    });

    it("refuses a wrong secret the same way as an unknown build", async () => {
      const { seedBuildingBuild, requestToken } = await setup();
      const { build } = await seedBuildingBuild();

      const wrongSecret = await requestToken({ username: `build_${build.id}`, password: mintRegistrySecret().secret, scopes: [] });
      const unknownBuild = await requestToken({ username: `build_${faker.string.uuid()}`, password: mintRegistrySecret().secret, scopes: [] });

      expect(await expectRefused(wrongSecret)).toEqual(await expectRefused(unknownBuild));
    });
  });

  async function expectRefused(response: Response) {
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe('Basic realm="Akash Console registry"');

    return await response.json();
  }

  async function startApiServer() {
    return await new Promise<{ server: ServerType; url: string }>(resolve => {
      const started = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, ({ port }) => resolve({ server: started, url: `http://127.0.0.1:${port}` }));
    });
  }

  async function setup(input: { productionDeploymentRef?: string | null } = {}) {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const appsTable = resolveTable("Apps");
    const credentialsTable = resolveTable("RegistryCredentials");
    const { user, organization } = await seedOrganizationWithOwner();
    const wallet = await seedOrganizationWallet({ organizationId: organization.id });
    const productionDeploymentRef = input.productionDeploymentRef === undefined ? faker.string.numeric(10) : input.productionDeploymentRef;
    const ownApp = await seedApp({ organizationId: organization.id, userId: user.id, productionDeploymentRef });

    async function seedBuildingBuild(overrides: Partial<Parameters<typeof seedAppBuild>[0]> = {}) {
      const { secret, hash } = mintRegistrySecret();
      const build = await seedAppBuild({ appId: ownApp.id, status: "building", startedAt: new Date(), registrySecretHash: hash, ...overrides });

      return { build, secret };
    }

    async function seedPullCredential(overrides: Partial<Parameters<typeof seedRegistryCredential>[0]> = {}) {
      const { secret, hash } = mintRegistrySecret();
      const credential = await seedRegistryCredential({ appId: ownApp.id, secretHash: hash, ...overrides });
      await db.update(appsTable).set({ registryCredentialId: credential.id }).where(eq(appsTable.id, ownApp.id));

      return { credential, secret };
    }

    async function indexProductionDeployment({ closedHeight }: { closedHeight: number | undefined }) {
      return await createDeployment({ owner: wallet.address, dseq: productionDeploymentRef ?? undefined, closedHeight });
    }

    async function findCredential(id: string) {
      const [row] = await db.select().from(credentialsTable).where(eq(credentialsTable.id, id));

      return row;
    }

    async function requestToken({ username, password, scopes }: { username: string; password: string; scopes: string[] }) {
      const query = new URLSearchParams({ service: SERVICE });
      scopes.forEach(scope => query.append("scope", scope));

      return await fetch(`${apiUrl}/v1/registry/token?${query}`, {
        headers: { Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}` }
      });
    }

    return { seedBuildingBuild, seedPullCredential, requestToken, indexProductionDeployment, findCredential };
  }
});
