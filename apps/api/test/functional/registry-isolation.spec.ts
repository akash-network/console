import { faker } from "@faker-js/faker";
import { serve, type ServerType } from "@hono/node-server";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "bun:test";
import { eq } from "drizzle-orm";
import { decodeJwt, SignJWT } from "jose";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { container } from "tsyringe";

import { UserAuthTokenService } from "@src/auth/services/user-auth-token/user-auth-token.service";
import type { ApiPgDatabase } from "@src/core";
import { JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { mintRegistrySecret } from "@src/git-deployment/lib/registry-secret/registry-secret";
import { RegistryTokenSigner } from "@src/git-deployment/lib/registry-token/registry-token";
import { mintReportToken } from "@src/git-deployment/lib/report-token/report-token";
import { AppBuildRepository } from "@src/git-deployment/repositories/app-build/app-build.repository";
import { AdvanceAppBuildHandler } from "@src/git-deployment/services/advance-app-build/advance-app-build.handler";
import { AdvanceAppBuild } from "@src/git-deployment/services/advance-app-build/advance-app-build.job";
import { AppBuildService, UNBOUND_IMAGE_MESSAGE } from "@src/git-deployment/services/app-build/app-build.service";
import { PruneAppImagesHandler } from "@src/git-deployment/services/prune-app-images/prune-app-images.handler";
import { PruneAppImages, pruneAppImagesKeyFor } from "@src/git-deployment/services/prune-app-images/prune-app-images.job";
import { BUILD_CREDENTIAL_GRACE_MS } from "@src/git-deployment/services/registry-realm/registry-realm.service";
import { app } from "@src/rest-app";

import { seedApp, seedAppBuild, seedRegistryCredential } from "@test/seeders/db/git-deployment.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { seedOrganizationWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { createGithubCommit } from "@test/seeders/git-deployment.seeder";
import { deleteQueuedJobs, expectJobCompleted, findJobRows, makeJobDue, useJobWorkers } from "@test/services/job-queue-harness";
import { createSelfSignedCertificate } from "@test/services/self-signed-certificate";
import {
  basicAuthorizationOf,
  type BasicCredentials,
  randomImage,
  registryClient,
  startTokenAuthRegistry,
  type TokenAuthRegistry
} from "@test/services/token-auth-registry";

const SERVICE = "registry.registry-isolation.test";
const ISSUER = "console-api-registry-isolation";
const DENIED = [401, 403];
const signing = createSelfSignedCertificate({ commonName: ISSUER });
const impostor = createSelfSignedCertificate({ commonName: ISSUER });
const BUILD_TIMEOUT_MS = 30 * 60 * 1000;
const LOAD_SCALE = Number(process.env.REGISTRY_LOAD_SCALE ?? 1);
const LOAD_CONCURRENCY = Number(process.env.REGISTRY_LOAD_CONCURRENCY ?? 50);
const MAX_P99_EXCHANGE_MS = 5_000;
const jobWorkers = useJobWorkers(() => [container.resolve(AdvanceAppBuildHandler), container.resolve(PruneAppImagesHandler)]);

describe("Registry isolation between Apps", () => {
  let server: ServerType;
  let registry: TokenAuthRegistry;

  beforeAll(async () => {
    const apiUrl = await startApiServer();
    registry = await startTokenAuthRegistry({
      realm: `${apiUrl}/v1/registry/token`,
      service: SERVICE,
      issuer: ISSUER,
      rootCertificatePem: signing.certificatePem
    });
    Object.assign(process.env, {
      GIT_DEPLOYMENTS_REGISTRY_HOST: registry.host,
      GIT_DEPLOYMENTS_REGISTRY_INSECURE: "true",
      GIT_DEPLOYMENTS_RUN_IMAGE: `${registry.host}/base/heroku-24:24`,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_PRIVATE_KEY: signing.privateKeyPem,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_CERTIFICATE: signing.certificatePem,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_SERVICE: SERVICE,
      GIT_DEPLOYMENTS_REGISTRY_TOKEN_ISSUER: ISSUER
    });
  }, 120_000);

  afterAll(async () => {
    await registry?.stop();
    if (server) await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
  });

  describe("a build credential", () => {
    it("pushes an image to its own App and pulls it back", async () => {
      const { victim } = await setup();

      const { image, statuses } = await victim.buildClient.pushImage(victim.repository, victim.build.id);
      const pulled = await victim.buildClient.pullManifest(victim.repository, victim.build.id);

      expect(statuses).toEqual([201, 201, 201]);
      expect(pulled.status).toBe(200);
      expect(pulled.headers.get("docker-content-digest")).toBe(image.manifestDigest);
    });

    it("cannot pull another App's image, by tag or by digest", async () => {
      const { victim, attacker, pushOwnImage } = await setup();
      const image = await pushOwnImage(victim);

      expect(DENIED).toContain((await attacker.buildClient.pullManifest(victim.repository, victim.build.id)).status);
      expect(DENIED).toContain((await attacker.buildClient.pullManifest(victim.repository, image.manifestDigest)).status);
      expect(DENIED).toContain(await attacker.buildClient.headBlob(victim.repository, image.layer.digest));
    });

    it("cannot push to, overwrite or delete in another App's repository", async () => {
      const { victim, attacker, pushOwnImage } = await setup();
      const image = await pushOwnImage(victim);

      const { statuses } = await attacker.buildClient.pushImage(victim.repository, victim.build.id);
      const deletion = await attacker.buildClient.request(`/v2/${victim.repository}/manifests/${image.manifestDigest}`, { method: "DELETE" });

      statuses.forEach(status => expect(DENIED).toContain(status));
      expect(DENIED).toContain(deletion.status);
      expect((await victim.buildClient.pullManifest(victim.repository, victim.build.id)).headers.get("docker-content-digest")).toBe(image.manifestDigest);
    });

    it("cannot mount another App's layer into its own repository, nor read it there by digest", async () => {
      const { victim, attacker, pushOwnImage } = await setup();
      const image = await pushOwnImage(victim);

      const mount = await attacker.buildClient.mountBlob(attacker.repository, image.layer.digest, victim.repository);

      expect(mount).not.toBe(201);
      expect(await attacker.buildClient.headBlob(attacker.repository, image.layer.digest)).toBe(404);
      expect((await attacker.buildClient.request(`/v2/${attacker.repository}/blobs/${image.layer.digest}`)).status).toBe(404);
    });

    it("cannot reference another App's layer from a manifest in its own repository", async () => {
      const { victim, attacker, pushOwnImage } = await setup();
      const image = await pushOwnImage(victim);
      await attacker.buildClient.uploadBlob(attacker.repository, image.config);

      const manifest = await attacker.buildClient.request(`/v2/${attacker.repository}/manifests/stolen`, {
        method: "PUT",
        headers: { "Content-Type": "application/vnd.oci.image.manifest.v1+json" },
        body: new Uint8Array(image.manifest)
      });

      expect(manifest.status).toBe(400);
      expect(await attacker.buildClient.headBlob(attacker.repository, image.layer.digest)).toBe(404);
    });

    it("cannot list the registry's repositories, nor another App's tags", async () => {
      const { victim, attacker, pushOwnImage } = await setup();
      await pushOwnImage(victim);

      expect(DENIED).toContain((await attacker.buildClient.request("/v2/_catalog")).status);
      expect(DENIED).toContain((await attacker.buildClient.request(`/v2/${victim.repository}/tags/list`)).status);
    });

    it("cannot delete in its own repository either", async () => {
      const { victim, pushOwnImage } = await setup();
      const image = await pushOwnImage(victim);

      const deletion = await victim.buildClient.request(`/v2/${victim.repository}/manifests/${image.manifestDigest}`, { method: "DELETE" });

      expect(DENIED).toContain(deletion.status);
    });

    it("stops getting tokens once its build has ended", async () => {
      const { victim, endBuild } = await setup();
      await endBuild(victim.build.id);

      const { statuses } = await victim.buildClient.pushImage(victim.repository, victim.build.id);

      statuses.forEach(status => expect(DENIED).toContain(status));
    });

    it("gets tokens that expire no later than its build's time limit plus the grace period", async () => {
      const { seedTenant, exchange } = await setup();
      const startedAt = new Date(Date.now() - BUILD_TIMEOUT_MS - BUILD_CREDENTIAL_GRACE_MS + 60_000);
      const late = await seedTenant({ buildStartedAt: startedAt });

      const { exp } = decodeJwt(await exchange(late.buildCredentials, [`repository:${late.repository}:pull,push`]));

      expect(exp).toBeLessThanOrEqual(Math.floor((startedAt.getTime() + BUILD_TIMEOUT_MS + BUILD_CREDENTIAL_GRACE_MS) / 1000));
      expect(exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
    });

    it("stops getting tokens once its build is past its time limit", async () => {
      const { seedTenant } = await setup();
      const late = await seedTenant({ buildStartedAt: new Date(Date.now() - 2 * 60 * 60 * 1000) });

      const { statuses } = await late.buildClient.pushImage(late.repository, late.build.id);

      statuses.forEach(status => expect(DENIED).toContain(status));
    });

    it("stops getting tokens once its App is deleted", async () => {
      const { victim, deleteApp } = await setup();
      await deleteApp(victim.app.id);

      const { statuses } = await victim.buildClient.pushImage(victim.repository, victim.build.id);

      statuses.forEach(status => expect(DENIED).toContain(status));
    });

    it("gets nothing with another build's id or a wrong secret", async () => {
      const { victim, attacker, pushOwnImage } = await setup();
      await pushOwnImage(victim);
      const borrowedId = registryClient(registry, { username: `build_${victim.build.id}`, password: attacker.buildSecret });
      const guessed = registryClient(registry, { username: `build_${victim.build.id}`, password: mintRegistrySecret().secret });

      expect(DENIED).toContain((await borrowedId.pullManifest(victim.repository, victim.build.id)).status);
      expect(DENIED).toContain((await guessed.pullManifest(victim.repository, victim.build.id)).status);
    });
  });

  describe("a pull credential", () => {
    it("pulls its own App's image", async () => {
      const { victim, pushOwnImage } = await setup();
      const image = await pushOwnImage(victim);

      const pulled = await victim.pullClient.pullManifest(victim.repository, image.manifestDigest);

      expect(pulled.status).toBe(200);
      expect((await victim.pullClient.request(`/v2/${victim.repository}/blobs/${image.layer.digest}`)).status).toBe(200);
    });

    it("cannot push, even to its own App", async () => {
      const { victim } = await setup();

      const { statuses } = await victim.pullClient.pushImage(victim.repository, "pushed-with-pull-credential");

      statuses.forEach(status => expect(DENIED).toContain(status));
    });

    it("cannot pull another App's image", async () => {
      const { victim, attacker, pushOwnImage } = await setup();
      const image = await pushOwnImage(victim);

      expect(DENIED).toContain((await attacker.pullClient.pullManifest(victim.repository, image.manifestDigest)).status);
      expect(DENIED).toContain((await attacker.pullClient.request(`/v2/${victim.repository}/blobs/${image.layer.digest}`)).status);
    });

    it("stops working once revoked", async () => {
      const { victim, revokePullCredential, pushOwnImage } = await setup();
      const image = await pushOwnImage(victim);
      await revokePullCredential(victim.pullCredentialId);

      expect(DENIED).toContain((await victim.pullClient.pullManifest(victim.repository, image.manifestDigest)).status);
    });
  });

  describe("the realm", () => {
    it.each([
      { case: "a namespace wildcard", scope: (victimRepository: string) => `repository:${victimRepository.replace(/[^/]+$/, "*")}:pull` },
      {
        case: "a path that climbs out of its own repository",
        scope: (victimRepository: string, ownRepository: string) => `repository:${ownRepository}/../${victimRepository.split("/")[1]}:pull`
      },
      { case: "another App's repository in upper case", scope: (victimRepository: string) => `repository:${victimRepository.toUpperCase()}:pull` },
      { case: "a wildcard action", scope: (victimRepository: string) => `repository:${victimRepository}:*` },
      { case: "the catalog", scope: () => "registry:catalog:*" }
    ])("grants nothing on $case", async ({ scope }) => {
      const { victim, attacker, exchange } = await setup();

      const token = await exchange(attacker.buildCredentials, [scope(victim.repository, attacker.repository)]);

      expect(decodeJwt(token).access).toEqual([]);
    });

    it("grants only what the credential covers when a scope asks for more", async () => {
      const { victim, attacker, exchange } = await setup();

      const token = await exchange(attacker.pullCredentials, [`repository:${attacker.repository}:pull,push,delete,*`, `repository:${victim.repository}:pull`]);

      expect(decodeJwt(token).access).toEqual([{ type: "repository", name: attacker.repository, actions: ["pull"] }]);
    });
  });

  describe("the registry", () => {
    it("refuses a token signed by a key outside its certificate bundle", async () => {
      const { victim, pullWithToken, pushOwnImage } = await setup();
      await pushOwnImage(victim);
      const forger = new RegistryTokenSigner({ privateKey: impostor.privateKeyPem, certificate: impostor.certificatePem, issuer: ISSUER, service: SERVICE });
      const { token } = await forger.sign({ subject: "forger", access: pullAccessTo(victim.repository), ttlSeconds: 300, now: Date.now() });

      expect(DENIED).toContain(await pullWithToken(victim.repository, victim.build.id, token));
    });

    it("refuses an unsigned token", async () => {
      const { victim, pullWithToken, pushOwnImage } = await setup();
      await pushOwnImage(victim);
      const now = Math.floor(Date.now() / 1000);
      const header = base64Url({ alg: "none", typ: "JWT" });
      const payload = base64Url({ iss: ISSUER, aud: SERVICE, sub: "forger", iat: now, nbf: now, exp: now + 300, access: pullAccessTo(victim.repository) });

      expect(DENIED).toContain(await pullWithToken(victim.repository, victim.build.id, `${header}.${payload}.`));
    });

    it("refuses a token whose claims were changed after signing", async () => {
      const { victim, attacker, exchange, pullWithToken, pushOwnImage } = await setup();
      await pushOwnImage(victim);
      const [header, payload, signature] = (await exchange(attacker.pullCredentials, [`repository:${attacker.repository}:pull`])).split(".");
      const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
      const tampered = base64Url({ ...claims, access: pullAccessTo(victim.repository) });

      expect(DENIED).toContain(await pullWithToken(victim.repository, victim.build.id, `${header}.${tampered}.${signature}`));
    });

    it.each([
      { case: "an expired token", issuer: ISSUER, service: SERVICE, issuedMsAgo: 60 * 60 * 1000 },
      { case: "a token for another registry", issuer: ISSUER, service: "registry.elsewhere.test", issuedMsAgo: 0 },
      { case: "a token from another issuer", issuer: "someone-else", service: SERVICE, issuedMsAgo: 0 }
    ])("refuses $case, even signed by Console's key", async ({ issuer, service, issuedMsAgo }) => {
      const { victim, pullWithToken, pushOwnImage } = await setup();
      await pushOwnImage(victim);
      const signer = new RegistryTokenSigner({ privateKey: signing.privateKeyPem, certificate: signing.certificatePem, issuer, service });
      const { token } = await signer.sign({ subject: "replayer", access: pullAccessTo(victim.repository), ttlSeconds: 300, now: Date.now() - issuedMsAgo });

      expect(DENIED).toContain(await pullWithToken(victim.repository, victim.build.id, token));
    });

    it("refuses a token signed with Console's key under another algorithm", async () => {
      const { victim, pullWithToken, pushOwnImage } = await setup();
      await pushOwnImage(victim);
      const token = await new SignJWT({ access: pullAccessTo(victim.repository) })
        .setProtectedHeader({ alg: "HS256", typ: "JWT", x5c: [signing.certificateDer.toString("base64")] })
        .setIssuer(ISSUER)
        .setAudience(SERVICE)
        .setSubject("confused")
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(new Uint8Array(signing.certificateDer));

      expect(DENIED).toContain(await pullWithToken(victim.repository, victim.build.id, token));
    });

    it("refuses anonymous access", async () => {
      const { victim, pushOwnImage } = await setup();
      await pushOwnImage(victim);
      const anonymous = registryClient(registry, undefined);

      expect(DENIED).toContain((await anonymous.pullManifest(victim.repository, victim.build.id)).status);
      expect(DENIED).toContain((await anonymous.request("/v2/_catalog")).status);
    });
  });

  describe("under concurrent load", () => {
    it("grants every credential exactly its own App, and nothing to a wrong secret, across concurrent exchanges", async () => {
      const { seedTenant, exchangeRaw } = await setup();
      const tenants = await Promise.all(Array.from({ length: 8 * LOAD_SCALE }, () => seedTenant()));
      const requests = Array.from({ length: 400 * LOAD_SCALE }, (_, index) => {
        const tenant = tenants[index % tenants.length];
        const target = tenants[(index * 7 + 3) % tenants.length];
        const kind = (["build", "pull", "wrong"] as const)[index % 3];
        const credentials =
          kind === "build"
            ? tenant.buildCredentials
            : kind === "pull"
              ? tenant.pullCredentials
              : { ...tenant.buildCredentials, password: mintRegistrySecret().secret };
        const expected =
          kind === "build"
            ? [{ type: "repository", name: tenant.repository, actions: ["pull", "push"] }]
            : kind === "pull"
              ? [{ type: "repository", name: tenant.repository, actions: ["pull"] }]
              : undefined;

        return { credentials, scopes: [`repository:${target.repository}:pull,push repository:${tenant.repository}:pull,push`], expected };
      });

      const results = await inPool(requests, LOAD_CONCURRENCY, async ({ credentials, scopes, expected }) => {
        const startedAt = performance.now();
        const response = await exchangeRaw(credentials, scopes);
        const elapsedMs = performance.now() - startedAt;
        const access = response.status === 200 ? decodeJwt(((await response.json()) as { token: string }).token).access : undefined;

        return { status: response.status, access, expected, elapsedMs };
      });

      const latencies = results.map(({ elapsedMs }) => elapsedMs).sort((a, b) => a - b);
      reportLoad("exchanges", { requests: results.length, concurrency: LOAD_CONCURRENCY, ...percentilesOf(latencies) });
      expect(results.filter(({ expected, status }) => (expected ? status !== 200 : status !== 401))).toEqual([]);
      expect(results.filter(({ expected, access }) => expected && JSON.stringify(access) !== JSON.stringify(expected))).toEqual([]);
      expect(percentilesOf(latencies).p99).toBeLessThan(MAX_P99_EXCHANGE_MS);
    });

    it("keeps Apps apart while they push their own images and attack each other's at the same time", async () => {
      const { seedTenant } = await setup();
      const tenants = await Promise.all(Array.from({ length: 6 * LOAD_SCALE }, () => seedTenant()));
      const startedAt = performance.now();

      const outcomes = await Promise.all(
        tenants.map(async (tenant, index) => {
          const neighbour = tenants[(index + 1) % tenants.length];
          const [own, crossPush, crossPull] = await Promise.all([
            tenant.buildClient.pushImage(tenant.repository, "concurrent"),
            tenant.buildClient.pushImage(neighbour.repository, "concurrent"),
            tenant.pullClient.pullManifest(neighbour.repository, "concurrent")
          ]);

          return { tenant, own, crossPush, crossPull: crossPull.status };
        })
      );

      reportLoad("pushes", { tenants: tenants.length, elapsedMs: Math.round(performance.now() - startedAt) });
      outcomes.forEach(({ own, crossPush, crossPull }) => {
        expect(own.statuses).toEqual([201, 201, 201]);
        crossPush.statuses.forEach(status => expect(DENIED).toContain(status));
        expect(DENIED).toContain(crossPull);
      });
      for (const { tenant, own } of outcomes) {
        const pulled = await tenant.pullClient.pullManifest(tenant.repository, "concurrent");
        expect(pulled.headers.get("docker-content-digest")).toBe(own.image.manifestDigest);
      }
    });
  });

  describe("Console", () => {
    it("reads the image a build pushed with a token of its own and moves the build on to its digest", async () => {
      const { victim, reportBuildResult, findBuild, pushOwnImage } = await setup();
      await jobWorkers();
      const image = await pushOwnImage(victim);

      const response = await reportBuildResult(victim.build.id, victim.reportToken, image.manifestDigest);

      expect(response.status).toBe(204);
      expect(await findBuild(victim.build.id)).toMatchObject({ status: "deploying", image: `${registry.host}/${victim.repository}@${image.manifestDigest}` });
      expect(await findJobRows(AdvanceAppBuild[JOB_NAME], { data: { buildId: victim.build.id, step: "deploy" }, state: "created" })).toHaveLength(1);
    });

    it("never deploys a superseded build's image pushed over the newer build's tag with a token issued before it was cancelled", async () => {
      const { victim, exchange, pushOwnImage, supersedeBuild, pushManifestWithToken, reportBuildResult, findBuild } = await setup();
      const supersededImage = await pushOwnImage(victim);
      const supersededToken = await exchange(victim.buildCredentials, [`repository:${victim.repository}:pull,push`]);
      const newer = await supersedeBuild(victim);
      const { image: newerImage, statuses } = await newer.buildClient.pushImage(victim.repository, newer.build.id, randomImage());

      const overwrite = await pushManifestWithToken(victim.repository, newer.build.id, supersededImage.manifest, supersededToken);
      const response = await reportBuildResult(newer.build.id, newer.reportToken, newerImage.manifestDigest);

      expect(statuses).toEqual([201, 201, 201]);
      expect(await findBuild(victim.build.id)).toMatchObject({ status: "cancelled" });
      expect(overwrite).toBe(201);
      expect(response.status).toBe(204);
      expect(await findBuild(newer.build.id)).toMatchObject({ status: "failed", image: null, error: UNBOUND_IMAGE_MESSAGE });
    });

    it("deploys the newer build's own image when no older token touched its tag", async () => {
      const { victim, pushOwnImage, supersedeBuild, reportBuildResult, findBuild } = await setup();
      await pushOwnImage(victim);
      const newer = await supersedeBuild(victim);
      const { image: newerImage } = await newer.buildClient.pushImage(victim.repository, newer.build.id, randomImage());

      await reportBuildResult(newer.build.id, newer.reportToken, newerImage.manifestDigest);

      expect(await findBuild(newer.build.id)).toMatchObject({
        status: "deploying",
        image: `${registry.host}/${victim.repository}@${newerImage.manifestDigest}`
      });
    });

    it("deletes the image a failed build pushed and the extra tag it parked beside it", async () => {
      const { victim, attacker, reportBuildFailure, pushOwnImage, pruneImagesOf, headManifest } = await setup();
      const image = await pushOwnImage(victim);
      const { image: parked, statuses } = await victim.buildClient.pushImage(victim.repository, "side");
      const neighbour = await pushOwnImage(attacker);
      expect(statuses).toEqual([201, 201, 201]);

      const response = await reportBuildFailure(victim.build.id, victim.reportToken);
      await pruneImagesOf(victim.app.id);

      expect(response.status).toBe(204);
      expect(await headManifest(victim.repository, image.manifestDigest)).toBe(404);
      expect(await headManifest(victim.repository, parked.manifestDigest)).toBe(404);
      expect(await headManifest(victim.repository, "side")).toBe(404);
      expect(await headManifest(attacker.repository, neighbour.manifestDigest)).toBe(200);
    });

    it("deletes everything left in an App's repository once the App is deleted", async () => {
      const { victim, pushOwnImage, pruneImagesOf, headManifest, deleteAppAsOwner } = await setup();
      const image = await pushOwnImage(victim);
      const { image: parked } = await victim.buildClient.pushImage(victim.repository, "side");

      const response = await deleteAppAsOwner(victim);
      await pruneImagesOf(victim.app.id);

      expect(response.status).toBe(204);
      expect(await headManifest(victim.repository, image.manifestDigest)).toBe(404);
      expect(await headManifest(victim.repository, parked.manifestDigest)).toBe(404);
    });
  });

  async function startApiServer() {
    return await new Promise<string>(resolve => {
      server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, ({ port }) => resolve(`http://127.0.0.1:${port}`));
    });
  }

  async function setup() {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const appBuildsTable = resolveTable("AppBuilds");
    const appsTable = resolveTable("Apps");
    const credentialsTable = resolveTable("RegistryCredentials");

    async function seedTenant(input: { buildStartedAt?: Date } = {}) {
      const { user, organization } = await seedOrganizationWithOwner({ user: { userId: `auth0|${randomBytes(12).toString("hex")}` } });
      await seedOrganizationWallet({ organizationId: organization.id });
      const tenantApp = await seedApp({ organizationId: organization.id, userId: user.id, productionDeploymentRef: faker.string.numeric(10) });
      const buildSecret = mintRegistrySecret();
      const pullSecret = mintRegistrySecret();
      const report = mintReportToken();
      const build = await seedAppBuild({
        appId: tenantApp.id,
        status: "building",
        startedAt: input.buildStartedAt ?? new Date(),
        registrySecretHash: buildSecret.hash,
        reportTokenHash: report.hash
      });
      const pullCredential = await seedRegistryCredential({ appId: tenantApp.id, secretHash: pullSecret.hash });
      await db.update(appsTable).set({ registryCredentialId: pullCredential.id }).where(eq(appsTable.id, tenantApp.id));
      const buildCredentials: BasicCredentials = { username: `build_${build.id}`, password: buildSecret.secret };
      const pullCredentials: BasicCredentials = { username: `pull_${pullCredential.id}`, password: pullSecret.secret };

      return {
        owner: user,
        organizationId: organization.id,
        app: tenantApp,
        build,
        repository: `apps/${tenantApp.id}`,
        buildSecret: buildSecret.secret,
        buildCredentials,
        pullCredentials,
        pullCredentialId: pullCredential.id,
        reportToken: report.token,
        buildClient: registryClient(registry, buildCredentials),
        pullClient: registryClient(registry, pullCredentials)
      };
    }

    async function exchangeRaw(credentials: BasicCredentials, scopes: string[]): Promise<Response> {
      const query = new URLSearchParams({ service: SERVICE });
      scopes.forEach(scope => query.append("scope", scope));
      const realm = new URL("/v1/registry/token", `http://127.0.0.1:${(server.address() as { port: number }).port}`);

      return await fetch(`${realm}?${query}`, { headers: { Authorization: basicAuthorizationOf(credentials) } });
    }

    async function exchange(credentials: BasicCredentials, scopes: string[]): Promise<string> {
      const response = await exchangeRaw(credentials, scopes);

      expect(response.status).toBe(200);

      return ((await response.json()) as { token: string }).token;
    }

    async function pullWithToken(repository: string, reference: string, token: string): Promise<number> {
      const response = await fetch(`${registry.url}/v2/${repository}/manifests/${reference}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.oci.image.manifest.v1+json" }
      });

      return response.status;
    }

    async function reportBuildResult(buildId: string, reportToken: string, digest: string) {
      const apiUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

      return await fetch(`${apiUrl}/v1/app-builds/${buildId}/result`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-console-build-token": reportToken },
        body: JSON.stringify({ status: "succeeded", digest })
      });
    }

    async function reportBuildFailure(buildId: string, reportToken: string) {
      const apiUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

      return await fetch(`${apiUrl}/v1/app-builds/${buildId}/result`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-console-build-token": reportToken },
        body: JSON.stringify({ status: "failed" })
      });
    }

    async function supersedeBuild(tenant: Awaited<ReturnType<typeof seedTenant>>) {
      await jobWorkers();
      const queued = await container.resolve(AppBuildService).queue(tenant.app, { trigger: "push", branch: "main", commit: createGithubCommit() });
      const buildSecret = mintRegistrySecret();
      const report = mintReportToken();
      await container
        .resolve(AppBuildRepository)
        .transition(queued.id, ["queued"], { status: "building", startedAt: new Date(), registrySecretHash: buildSecret.hash, reportTokenHash: report.hash });
      const buildCredentials: BasicCredentials = { username: `build_${queued.id}`, password: buildSecret.secret };

      return { build: queued, reportToken: report.token, buildClient: registryClient(registry, buildCredentials) };
    }

    async function pushManifestWithToken(repository: string, tag: string, manifest: Buffer, token: string): Promise<number> {
      const response = await fetch(`${registry.url}/v2/${repository}/manifests/${tag}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/vnd.oci.image.manifest.v1+json" },
        body: new Uint8Array(manifest)
      });

      return response.status;
    }

    async function findBuild(id: string) {
      const [row] = await db.select().from(appBuildsTable).where(eq(appBuildsTable.id, id));

      return row;
    }

    async function endBuild(id: string) {
      await db.update(appBuildsTable).set({ status: "failed", finishedAt: new Date() }).where(eq(appBuildsTable.id, id));
    }

    async function deleteApp(id: string) {
      await db.delete(appsTable).where(eq(appsTable.id, id));
    }

    async function revokePullCredential(id: string) {
      await db.update(credentialsTable).set({ revokedAt: new Date() }).where(eq(credentialsTable.id, id));
    }

    async function pushOwnImage(tenant: Awaited<ReturnType<typeof seedTenant>>) {
      const { image, statuses } = await tenant.buildClient.pushImage(tenant.repository, tenant.build.id);

      expect(statuses).toEqual([201, 201, 201]);

      return image;
    }

    async function pruneImagesOf(appId: string) {
      const { startWorkers } = await jobWorkers();
      const singletonKey = pruneAppImagesKeyFor(appId);
      await deleteQueuedJobs(AdvanceAppBuild[JOB_NAME]);
      await startWorkers();
      await makeJobDue(PruneAppImages[JOB_NAME], { singletonKey });

      return await expectJobCompleted(PruneAppImages[JOB_NAME], { singletonKey });
    }

    async function headManifest(repository: string, reference: string): Promise<number> {
      const signer = new RegistryTokenSigner({ privateKey: signing.privateKeyPem, certificate: signing.certificatePem, issuer: ISSUER, service: SERVICE });
      const { token } = await signer.sign({ subject: "observer", access: pullAccessTo(repository), ttlSeconds: 60, now: Date.now() });
      const response = await fetch(`${registry.url}/v2/${repository}/manifests/${reference}`, {
        method: "HEAD",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.oci.image.manifest.v1+json" }
      });

      return response.status;
    }

    async function deleteAppAsOwner(tenant: Awaited<ReturnType<typeof seedTenant>>) {
      const sessionToken = randomBytes(20).toString("hex");
      vi.spyOn(container.resolve(UserAuthTokenService), "getValidUserId").mockImplementation(async header =>
        header.replace(/^Bearer +/i, "") === sessionToken ? (tenant.owner.userId ?? null) : null
      );
      vi.spyOn(container.resolve(FeatureFlagsService), "isEnabled").mockImplementation(flag => flag === FeatureFlags.GIT_DEPLOYMENTS);
      onTestFinished(() => {
        vi.restoreAllMocks();
      });
      const apiUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

      return await fetch(`${apiUrl}/v1/apps/${tenant.app.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${sessionToken}`, "x-organization-id": tenant.organizationId }
      });
    }

    const [victim, attacker] = await Promise.all([seedTenant(), seedTenant()]);

    return {
      victim,
      attacker,
      seedTenant,
      pushOwnImage,
      exchange,
      exchangeRaw,
      pullWithToken,
      reportBuildResult,
      reportBuildFailure,
      supersedeBuild,
      pushManifestWithToken,
      pruneImagesOf,
      headManifest,
      deleteAppAsOwner,
      findBuild,
      endBuild,
      deleteApp,
      revokePullCredential
    };
  }
});

function pullAccessTo(repository: string) {
  return [{ type: "repository" as const, name: repository, actions: ["pull" as const] }];
}

function base64Url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

async function inPool<T, R>(items: T[], concurrency: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;

  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await work(items[index]);
      }
    })
  );

  return results;
}

function percentilesOf(sortedMs: number[]) {
  const at = (fraction: number) => Math.round(sortedMs[Math.min(sortedMs.length - 1, Math.floor(fraction * sortedMs.length))]);

  return { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: Math.round(sortedMs[sortedMs.length - 1]) };
}

function reportLoad(name: string, figures: Record<string, number>) {
  const reportPath = process.env.REGISTRY_LOAD_REPORT;

  if (reportPath) writeFileSync(`${reportPath}.${name}.json`, JSON.stringify(figures));
}
