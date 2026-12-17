import { faker } from "@faker-js/faker";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CreateLogger } from "@src/core/providers/logging.provider";
import { envSchema } from "@src/git-deployment/config/env.config";
import { matchesRegistrySecret } from "@src/git-deployment/lib/registry-secret/registry-secret";
import type { RegistryCredentialRepository } from "@src/git-deployment/repositories/registry-credential/registry-credential.repository";
import type { RegistryTokenService } from "@src/git-deployment/services/registry-token/registry-token.service";
import { IMAGE_MEASURE_DEADLINE_MS, ImageRegistryService, MAX_IMAGE_LAYERS, MAX_INDEX_ENTRIES, MAX_MANIFEST_BYTES } from "./image-registry.service";

const HOST = "registry.example.com";
const IMAGE = { appId: "app-1", buildId: "build-1" };
const BASE_URL = "https://registry.example.com/v2/apps/app-1";
const ROOT_URL = `${BASE_URL}/manifests/build-1`;
const DIGEST = digestOf("4");
const AMD64_DIGEST = digestOf("a");
const ARM64_DIGEST = digestOf("b");
const CONFIG_DIGEST = digestOf("c");
const ARM64_CONFIG_DIGEST = digestOf("d");
const BASE_LAYER_DIGEST = digestOf("e");
const APP_LAYER_DIGEST = digestOf("f");
const OCI_IMAGE = "application/vnd.oci.image.manifest.v1+json";
const DOCKER_IMAGE = "application/vnd.docker.distribution.manifest.v2+json";
const OCI_INDEX = "application/vnd.oci.image.index.v1+json";
const DOCKER_LIST = "application/vnd.docker.distribution.manifest.list.v2+json";
const MANIFEST_TYPES = `${OCI_INDEX}, ${DOCKER_LIST}, ${OCI_IMAGE}, ${DOCKER_IMAGE}`;
const NOT_CONFIGURED = {
  status: 503,
  message: "Git deployments have no image registry in this Console environment",
  errorCode: "image_registry_not_configured"
};

describe(ImageRegistryService.name, () => {
  describe("pushReferenceOf", () => {
    it("returns the App's repository in the registry, tagged by build", () => {
      const { service } = setup({ host: HOST });

      expect(service.pushReferenceOf(IMAGE)).toBe("registry.example.com/apps/app-1:build-1");
    });

    it("throws a 503 when there is no registry", () => {
      const { service } = setup({});

      expect(() => service.pushReferenceOf(IMAGE)).toThrow(expect.objectContaining(NOT_CONFIGURED));
    });
  });

  describe("credentials", () => {
    it("returns the registry credentials when both are set", () => {
      const { service } = setup({ host: HOST, username: "pusher", password: "hunter2" });

      expect(service.credentials).toEqual({ host: HOST, username: "pusher", password: "hunter2" });
    });

    it("returns undefined without a password", () => {
      const { service } = setup({ host: HOST, username: "pusher" });

      expect(service.credentials).toBeUndefined();
    });

    it("returns undefined without a username", () => {
      const { service } = setup({ host: HOST, password: "hunter2" });

      expect(service.credentials).toBeUndefined();
    });
  });

  describe("issueBuildCredentials", () => {
    it("issues a credential named after the build, keeping only the hash of its secret, when the registry asks Console for tokens", () => {
      const { service } = setup({ host: HOST, username: "pusher", password: faker.string.alphanumeric(24), tokenAuth: true });

      const { credentials, secretHash } = service.issueBuildCredentials("build-1");

      expect(credentials).toEqual({ host: HOST, username: "build_build-1", password: expect.stringMatching(/^[\w-]{43}$/) });
      expect(matchesRegistrySecret(credentials?.password ?? "", secretHash)).toBe(true);
    });

    it("issues a different secret to every build", () => {
      const { service } = setup({ host: HOST, tokenAuth: true });

      const first = service.issueBuildCredentials("build-1");
      const second = service.issueBuildCredentials("build-1");

      expect(first.credentials?.password).not.toBe(second.credentials?.password);
      expect(first.secretHash).not.toBe(second.secretHash);
    });

    it("hands out the shared credential, with nothing to record, while the registry does not use token auth", () => {
      const sharedPassword = faker.string.alphanumeric(24);
      const { service } = setup({ host: HOST, username: "pusher", password: sharedPassword });

      expect(service.issueBuildCredentials("build-1")).toEqual({ credentials: { host: HOST, username: "pusher", password: sharedPassword }, secretHash: null });
    });
  });

  describe("issuePullCredentials", () => {
    it("stores a pull credential for the App, keeping only the hash of its secret, and returns it named after its id", async () => {
      const { service, registryCredentialRepository } = setup({ host: HOST, username: "pusher", password: "hunter2", tokenAuth: true });
      registryCredentialRepository.create.mockImplementation(async ({ appId, secretHash }) => ({
        id: "credential-1",
        appId,
        secretHash,
        createdAt: new Date(),
        revokedAt: null
      }));

      const { credentials, credentialId } = await service.issuePullCredentials("app-1");

      const { appId, secretHash } = registryCredentialRepository.create.mock.calls[0][0];
      expect(appId).toBe("app-1");
      expect(credentialId).toBe("credential-1");
      expect(credentials).toEqual({ host: HOST, username: "pull_credential-1", password: expect.stringMatching(/^[\w-]{43}$/) });
      expect(matchesRegistrySecret(credentials?.password ?? "", secretHash)).toBe(true);
    });

    it("stores nothing when there is no registry", async () => {
      const { service, registryCredentialRepository } = setup({ tokenAuth: true });

      await expect(service.issuePullCredentials("app-1")).rejects.toMatchObject(NOT_CONFIGURED);
      expect(registryCredentialRepository.create).not.toHaveBeenCalled();
    });

    it("returns the shared credential, storing nothing, while the registry does not use token auth", async () => {
      const { service, registryCredentialRepository } = setup({ host: HOST, username: "pusher", password: "hunter2" });

      expect(await service.issuePullCredentials("app-1")).toEqual({ credentials: { host: HOST, username: "pusher", password: "hunter2" }, credentialId: null });
      expect(registryCredentialRepository.create).not.toHaveBeenCalled();
    });
  });

  describe("revokePullCredentialsOtherThan", () => {
    it("revokes every pull credential of the App but the one kept", async () => {
      const { service, registryCredentialRepository } = setup({ host: HOST });

      await service.revokePullCredentialsOtherThan("app-1", "credential-1");

      expect(registryCredentialRepository.revokeAllOfAppExcept).toHaveBeenCalledWith("app-1", "credential-1");
    });
  });

  describe("isPullCredentialActive", () => {
    it.each([
      { state: "unrevoked", stored: { revokedAt: null }, active: true },
      { state: "revoked", stored: { revokedAt: new Date() }, active: false },
      { state: "missing", stored: undefined, active: false }
    ])("answers $active for a $state pull credential", async ({ stored, active }) => {
      const { service, registryCredentialRepository } = setup({ host: HOST });
      registryCredentialRepository.findById.mockResolvedValue(
        stored && { id: "credential-1", appId: "app-1", secretHash: "hash", createdAt: new Date(), ...stored }
      );

      expect(await service.isPullCredentialActive("credential-1")).toBe(active);
      expect(registryCredentialRepository.findById).toHaveBeenCalledWith("credential-1");
    });
  });

  describe("insecureHost", () => {
    it("returns the registry host when the registry is plain HTTP", () => {
      const { service } = setup({ host: HOST, insecure: "true" });

      expect(service.insecureHost).toBe(HOST);
    });

    it("returns undefined for a registry over HTTPS", () => {
      const { service } = setup({ host: HOST, insecure: "false" });

      expect(service.insecureHost).toBeUndefined();
    });
  });

  describe("findPushedImage", () => {
    it("returns the image by the digest the registry answers with, and the bytes the registry reports for each of its blobs", async () => {
      const { service, fetchMock } = setup({
        host: HOST,
        username: "pusher",
        password: "hunter2",
        routes: {
          [ROOT_URL]: () => manifestResponse(imageManifest(CONFIG_DIGEST, [BASE_LAYER_DIGEST, APP_LAYER_DIGEST]), { digest: DIGEST }),
          ...blobRoutes({ [CONFIG_DIGEST]: 7_000, [BASE_LAYER_DIGEST]: 30_000_000, [APP_LAYER_DIGEST]: 4_500_000 })
        }
      });

      const image = await service.findPushedImage(IMAGE);

      expect(image).toEqual({ reference: `registry.example.com/apps/app-1@${DIGEST}`, bytes: 34_507_000 });
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(fetchMock).toHaveBeenCalledWith(ROOT_URL, {
        headers: { Accept: MANIFEST_TYPES, Authorization: "Basic cHVzaGVyOmh1bnRlcjI=" },
        signal: expect.any(AbortSignal)
      });
      expect(fetchMock).toHaveBeenCalledWith(`${BASE_URL}/blobs/${BASE_LAYER_DIGEST}`, {
        method: "HEAD",
        headers: { Authorization: "Basic cHVzaGVyOmh1bnRlcjI=" },
        signal: expect.any(AbortSignal)
      });
    });

    it("asks a plain HTTP registry over HTTP, without credentials when it has none", async () => {
      const { service, fetchMock } = setup({
        host: HOST,
        insecure: "true",
        routes: {
          "http://registry.example.com/v2/apps/app-1/manifests/build-1": () =>
            manifestResponse(imageManifest(CONFIG_DIGEST, [APP_LAYER_DIGEST]), { digest: DIGEST }),
          ...blobRoutes({ [CONFIG_DIGEST]: 1_000, [APP_LAYER_DIGEST]: 2_000 }, "http://registry.example.com/v2/apps/app-1")
        }
      });

      expect(await service.findPushedImage(IMAGE)).toEqual({ reference: `registry.example.com/apps/app-1@${DIGEST}`, bytes: 3_000 });
      expect(fetchMock).toHaveBeenCalledWith("http://registry.example.com/v2/apps/app-1/manifests/build-1", {
        headers: { Accept: MANIFEST_TYPES },
        signal: expect.any(AbortSignal)
      });
      expect(fetchMock).toHaveBeenCalledWith(`http://registry.example.com/v2/apps/app-1/blobs/${CONFIG_DIGEST}`, {
        method: "HEAD",
        headers: {},
        signal: expect.any(AbortSignal)
      });
    });

    it("counts every image of a multi-platform index, and a blob the images share only once", async () => {
      const { service, fetchMock } = setup({
        host: HOST,
        routes: {
          [ROOT_URL]: () => manifestResponse(indexOf([AMD64_DIGEST, ARM64_DIGEST]), { digest: DIGEST, mediaType: DOCKER_LIST }),
          [`${BASE_URL}/manifests/${AMD64_DIGEST}`]: () => manifestResponse(imageManifest(CONFIG_DIGEST, [BASE_LAYER_DIGEST]), { mediaType: DOCKER_IMAGE }),
          [`${BASE_URL}/manifests/${ARM64_DIGEST}`]: () => manifestResponse(imageManifest(ARM64_CONFIG_DIGEST, [BASE_LAYER_DIGEST, APP_LAYER_DIGEST])),
          ...blobRoutes({ [CONFIG_DIGEST]: 1_000, [ARM64_CONFIG_DIGEST]: 2_000, [BASE_LAYER_DIGEST]: 20_000, [APP_LAYER_DIGEST]: 40_000 })
        }
      });

      const image = await service.findPushedImage(IMAGE);

      expect(image).toEqual({ reference: `registry.example.com/apps/app-1@${DIGEST}`, bytes: 63_000 });
      expect(urlsAskedOf(fetchMock).filter(url => url === `${BASE_URL}/blobs/${BASE_LAYER_DIGEST}`)).toHaveLength(1);
    });

    it("reads an image an index names twice only once", async () => {
      const { service, fetchMock } = setup({
        host: HOST,
        routes: {
          [ROOT_URL]: () => manifestResponse(indexOf([AMD64_DIGEST, AMD64_DIGEST]), { digest: DIGEST, mediaType: OCI_INDEX }),
          [`${BASE_URL}/manifests/${AMD64_DIGEST}`]: () => manifestResponse(imageManifest(CONFIG_DIGEST, [APP_LAYER_DIGEST])),
          ...blobRoutes({ [CONFIG_DIGEST]: 1_000, [APP_LAYER_DIGEST]: 2_000 })
        }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: 3_000 });
      expect(urlsAskedOf(fetchMock).filter(url => url === `${BASE_URL}/manifests/${AMD64_DIGEST}`)).toHaveLength(1);
    });

    it("accepts a manifest whose media type carries parameters", async () => {
      const { service } = setup({
        host: HOST,
        routes: {
          [ROOT_URL]: () => manifestResponse(imageManifest(CONFIG_DIGEST, [APP_LAYER_DIGEST]), { digest: DIGEST, mediaType: `${OCI_IMAGE}; charset=utf-8` }),
          ...blobRoutes({ [CONFIG_DIGEST]: 1_000, [APP_LAYER_DIGEST]: 2_000 })
        }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: 3_000 });
    });

    it("leaves the size unknown, and warns, when an index names another index", async () => {
      const { service, logger, createLogger } = setup({
        host: HOST,
        routes: {
          [ROOT_URL]: () => manifestResponse(indexOf([AMD64_DIGEST]), { digest: DIGEST, mediaType: OCI_INDEX }),
          [`${BASE_URL}/manifests/${AMD64_DIGEST}`]: () => manifestResponse(indexOf([ARM64_DIGEST]), { mediaType: OCI_INDEX })
        }
      });

      expect(await service.findPushedImage(IMAGE)).toEqual({ reference: `registry.example.com/apps/app-1@${DIGEST}`, bytes: undefined });
      expect(logger.warn).toHaveBeenCalledWith({
        event: "IMAGE_SIZE_UNKNOWN",
        appId: "app-1",
        reference: "build-1",
        error: expect.objectContaining({ message: "The index of build-1 names another index" })
      });
      expect(createLogger).toHaveBeenCalledWith({ context: "ImageRegistryService" });
    });

    it("leaves the size unknown without reading any image of an index that names too many", async () => {
      const digests = Array.from({ length: MAX_INDEX_ENTRIES + 1 }, (_, index) => `sha256:${index.toString(16).padStart(64, "0")}`);
      const { service, fetchMock } = setup({
        host: HOST,
        routes: { [ROOT_URL]: () => manifestResponse(indexOf(digests), { digest: DIGEST, mediaType: OCI_INDEX }) }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: undefined });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("reads every image of an index that names as many as allowed", async () => {
      const digests = Array.from({ length: MAX_INDEX_ENTRIES }, (_, index) => digestOf(index.toString(16)));
      const { service } = setup({
        host: HOST,
        routes: {
          [ROOT_URL]: () => manifestResponse(indexOf(digests), { digest: DIGEST, mediaType: OCI_INDEX }),
          ...Object.fromEntries(
            digests.map(digest => [`${BASE_URL}/manifests/${digest}`, () => manifestResponse(imageManifest(CONFIG_DIGEST, [APP_LAYER_DIGEST]))])
          ),
          ...blobRoutes({ [CONFIG_DIGEST]: 1_000, [APP_LAYER_DIGEST]: 2_000 })
        }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: 3_000 });
    });

    it("leaves the size unknown when an image has more layers than allowed", async () => {
      const layers = Array.from({ length: MAX_IMAGE_LAYERS + 1 }, () => APP_LAYER_DIGEST);
      const { service } = setup({
        host: HOST,
        routes: {
          [ROOT_URL]: () => manifestResponse(imageManifest(CONFIG_DIGEST, layers), { digest: DIGEST }),
          ...blobRoutes({ [CONFIG_DIGEST]: 1, [APP_LAYER_DIGEST]: 1 })
        }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: undefined });
    });

    it("leaves the size unknown when the registry cannot return an image an index names", async () => {
      const { service, logger } = setup({
        host: HOST,
        routes: { [ROOT_URL]: () => manifestResponse(indexOf([AMD64_DIGEST]), { digest: DIGEST, mediaType: OCI_INDEX }) }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: undefined });
      expectSizeUnknownBecause(logger, "The image registry answered with status 404 for a manifest");
    });

    it("leaves the size unknown without asking further when an index names something other than a digest", async () => {
      const { service, fetchMock } = setup({
        host: HOST,
        routes: {
          [ROOT_URL]: () => manifestResponse({ manifests: [{ digest: "../../other-app/manifests/latest" }] }, { digest: DIGEST, mediaType: OCI_INDEX })
        }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: undefined });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("leaves the size unknown for a manifest that is neither an image nor an index", async () => {
      const { service, fetchMock, logger } = setup({
        host: HOST,
        routes: { [ROOT_URL]: () => manifestResponse(imageManifest(CONFIG_DIGEST, [APP_LAYER_DIGEST]), { digest: DIGEST, mediaType: "application/json" }) }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: undefined });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expectSizeUnknownBecause(logger, 'The image registry answered with a manifest of unsupported type "application/json"');
    });

    it("leaves the size unknown for a manifest the registry gives no media type", async () => {
      const { service, logger } = setup({
        host: HOST,
        routes: {
          [ROOT_URL]: () => new Response(new TextEncoder().encode(JSON.stringify(indexOf([AMD64_DIGEST]))), { headers: { "docker-content-digest": DIGEST } })
        }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: undefined });
      expectSizeUnknownBecause(logger, 'The image registry answered with a manifest of unsupported type ""');
    });

    it("leaves the size unknown for an image with no layers", async () => {
      const { service } = setup({
        host: HOST,
        routes: { [ROOT_URL]: () => manifestResponse(imageManifest(CONFIG_DIGEST, []), { digest: DIGEST }), ...blobRoutes({ [CONFIG_DIGEST]: 1_000 }) }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: undefined });
    });

    it("leaves the size unknown for a manifest larger than the bound, without reading it whole", async () => {
      const oversized = JSON.stringify({ ...imageManifest(CONFIG_DIGEST, [APP_LAYER_DIGEST]), annotations: { padding: "x".repeat(MAX_MANIFEST_BYTES) } });
      const { service, logger } = setup({
        host: HOST,
        routes: {
          [ROOT_URL]: () => new Response(oversized, { headers: { "content-type": OCI_IMAGE, "docker-content-digest": DIGEST } }),
          ...blobRoutes({ [CONFIG_DIGEST]: 1, [APP_LAYER_DIGEST]: 1 })
        }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: undefined });
      expectSizeUnknownBecause(logger, `The manifest is larger than ${MAX_MANIFEST_BYTES} bytes`);
    });

    it("measures a manifest of exactly the bound", async () => {
      const manifest = JSON.stringify(imageManifest(CONFIG_DIGEST, [APP_LAYER_DIGEST]));
      const padded = `${manifest}${" ".repeat(MAX_MANIFEST_BYTES - manifest.length)}`;
      const { service } = setup({
        host: HOST,
        routes: {
          [ROOT_URL]: () => new Response(padded, { headers: { "content-type": OCI_IMAGE, "docker-content-digest": DIGEST } }),
          ...blobRoutes({ [CONFIG_DIGEST]: 1, [APP_LAYER_DIGEST]: 2 })
        }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: 3 });
    });

    it("leaves the size unknown when the registry cannot answer for a blob", async () => {
      const { service, logger } = setup({
        host: HOST,
        routes: {
          [ROOT_URL]: () => manifestResponse(imageManifest(CONFIG_DIGEST, [APP_LAYER_DIGEST]), { digest: DIGEST }),
          ...blobRoutes({ [CONFIG_DIGEST]: 1_000 }),
          [`${BASE_URL}/blobs/${APP_LAYER_DIGEST}`]: () => new Response(null, { status: 500, headers: { "content-length": "2000" } })
        }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: undefined });
      expectSizeUnknownBecause(logger, `The image registry answered with status 500 and no size for blob ${APP_LAYER_DIGEST}`);
    });

    it("leaves the size unknown when the registry gives no size for a blob", async () => {
      const { service } = setup({
        host: HOST,
        routes: {
          [ROOT_URL]: () => manifestResponse(imageManifest(CONFIG_DIGEST, [APP_LAYER_DIGEST]), { digest: DIGEST }),
          ...blobRoutes({ [CONFIG_DIGEST]: 1_000 }),
          [`${BASE_URL}/blobs/${APP_LAYER_DIGEST}`]: () => new Response(null, { status: 200 })
        }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: undefined });
    });

    it.each(["12 bytes", "-12"])("leaves the size unknown when the registry gives a blob the size %j", async contentLength => {
      const { service } = setup({
        host: HOST,
        routes: {
          [ROOT_URL]: () => manifestResponse(imageManifest(CONFIG_DIGEST, [APP_LAYER_DIGEST]), { digest: DIGEST }),
          ...blobRoutes({ [CONFIG_DIGEST]: 1_000 }),
          [`${BASE_URL}/blobs/${APP_LAYER_DIGEST}`]: () => new Response(null, { status: 200, headers: { "content-length": contentLength } })
        }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: undefined });
    });

    it("leaves the size unknown once the whole measurement runs past its deadline", async () => {
      const deadline = new AbortController();
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => (ms === IMAGE_MEASURE_DEADLINE_MS ? deadline.signal : timeout(ms)));
      const { service, fetchMock } = setup({
        host: HOST,
        routes: {
          [ROOT_URL]: () => {
            deadline.abort(new Error("deadline"));
            return manifestResponse(imageManifest(CONFIG_DIGEST, [APP_LAYER_DIGEST]), { digest: DIGEST });
          },
          ...blobRoutes({ [CONFIG_DIGEST]: 1_000, [APP_LAYER_DIGEST]: 2_000 })
        }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: undefined });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("returns undefined when the build pushed no image", async () => {
      const { service } = setup({ host: HOST, routes: {} });

      expect(await service.findPushedImage(IMAGE)).toBeUndefined();
    });

    it("throws when the registry fails", async () => {
      const { service } = setup({
        host: HOST,
        routes: { [ROOT_URL]: () => new Response(null, { status: 500, headers: { "docker-content-digest": DIGEST } }) }
      });

      await expect(service.findPushedImage(IMAGE)).rejects.toThrow("The image registry answered with status 500 for build build-1");
    });

    it("throws when the registry answers without a digest", async () => {
      const { service } = setup({ host: HOST, routes: { [ROOT_URL]: () => manifestResponse(imageManifest(CONFIG_DIGEST, [APP_LAYER_DIGEST])) } });

      await expect(service.findPushedImage(IMAGE)).rejects.toThrow("The image registry answered with status 200 for build build-1");
    });

    it("switches to a pull token Console signs itself once a registry in token auth mode challenges, and keeps it for the whole measurement", async () => {
      const { service, fetchMock, registryTokenService } = setup({
        host: HOST,
        username: "pusher",
        password: "hunter2",
        pullToken: "signed-pull-token",
        routes: {
          [ROOT_URL]: init =>
            bearerOnly(init, "signed-pull-token", () => manifestResponse(imageManifest(CONFIG_DIGEST, [APP_LAYER_DIGEST]), { digest: DIGEST })),
          [`${BASE_URL}/blobs/${CONFIG_DIGEST}`]: init => bearerOnly(init, "signed-pull-token", () => blobResponse(1_000)),
          [`${BASE_URL}/blobs/${APP_LAYER_DIGEST}`]: init => bearerOnly(init, "signed-pull-token", () => blobResponse(2_000))
        }
      });

      const image = await service.findPushedImage(IMAGE);

      expect(image).toEqual({ reference: `registry.example.com/apps/app-1@${DIGEST}`, bytes: 3_000 });
      expect(registryTokenService.signConsolePullToken).toHaveBeenCalledTimes(1);
      expect(registryTokenService.signConsolePullToken).toHaveBeenCalledWith("app-1");
      expect(authorizationsSentBy(fetchMock)).toEqual([
        "Basic cHVzaGVyOmh1bnRlcjI=",
        "Bearer signed-pull-token",
        "Bearer signed-pull-token",
        "Bearer signed-pull-token"
      ]);
    });

    it("asks a registry in token auth mode with a token straight away when Console has no shared credential", async () => {
      const { service, fetchMock } = setup({
        host: HOST,
        pullToken: "signed-pull-token",
        routes: {
          [ROOT_URL]: init =>
            bearerOnly(init, "signed-pull-token", () => manifestResponse(imageManifest(CONFIG_DIGEST, [APP_LAYER_DIGEST]), { digest: DIGEST })),
          ...blobRoutes({ [CONFIG_DIGEST]: 1_000, [APP_LAYER_DIGEST]: 2_000 })
        }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: 3_000 });
      expect(authorizationsSentBy(fetchMock).slice(0, 2)).toEqual([undefined, "Bearer signed-pull-token"]);
    });

    it("throws on the challenge when Console signs no registry tokens", async () => {
      const { service, fetchMock } = setup({ host: HOST, routes: { [ROOT_URL]: () => bearerChallenge() } });

      await expect(service.findPushedImage(IMAGE)).rejects.toThrow("The image registry answered with status 401 for build build-1");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("signs no token for a 401 that asks for Basic credentials", async () => {
      const { service, registryTokenService } = setup({
        host: HOST,
        pullToken: "signed-pull-token",
        routes: { [ROOT_URL]: () => new Response(null, { status: 401, headers: { "www-authenticate": 'Basic realm="bearer registry"' } }) }
      });

      await expect(service.findPushedImage(IMAGE)).rejects.toThrow("The image registry answered with status 401 for build build-1");
      expect(registryTokenService.signConsolePullToken).not.toHaveBeenCalled();
    });

    it("signs no token for a 401 without a challenge", async () => {
      const { service, registryTokenService } = setup({
        host: HOST,
        pullToken: "signed-pull-token",
        routes: { [ROOT_URL]: () => new Response(null, { status: 401 }) }
      });

      await expect(service.findPushedImage(IMAGE)).rejects.toThrow("The image registry answered with status 401 for build build-1");
      expect(registryTokenService.signConsolePullToken).not.toHaveBeenCalled();
    });

    it("signs no token for a challenge on an answer other than 401", async () => {
      const { service, registryTokenService } = setup({
        host: HOST,
        pullToken: "signed-pull-token",
        routes: {
          [ROOT_URL]: () => new Response(null, { status: 403, headers: { "www-authenticate": 'Bearer realm="https://console.test/v1/registry/token"' } })
        }
      });

      await expect(service.findPushedImage(IMAGE)).rejects.toThrow("The image registry answered with status 403 for build build-1");
      expect(registryTokenService.signConsolePullToken).not.toHaveBeenCalled();
    });

    it("signs only once, and leaves the size unknown, when the registry refuses the token it signed for a blob", async () => {
      const { service, registryTokenService } = setup({
        host: HOST,
        pullToken: "signed-pull-token",
        routes: {
          [ROOT_URL]: init =>
            bearerOnly(init, "signed-pull-token", () => manifestResponse(imageManifest(CONFIG_DIGEST, [APP_LAYER_DIGEST]), { digest: DIGEST })),
          [`${BASE_URL}/blobs/${CONFIG_DIGEST}`]: () => bearerChallenge(),
          ...blobRoutes({ [APP_LAYER_DIGEST]: 2_000 })
        }
      });

      expect(await service.findPushedImage(IMAGE)).toMatchObject({ bytes: undefined });
      expect(registryTokenService.signConsolePullToken).toHaveBeenCalledTimes(1);
    });

    it("signs only once when the registry refuses the token it signed", async () => {
      const { service, fetchMock, registryTokenService } = setup({
        host: HOST,
        pullToken: "signed-pull-token",
        routes: { [ROOT_URL]: () => bearerChallenge() }
      });

      await expect(service.findPushedImage(IMAGE)).rejects.toThrow("The image registry answered with status 401 for build build-1");
      expect(registryTokenService.signConsolePullToken).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("throws a 503 without asking anyone when there is no registry", async () => {
      const { service, fetchMock } = setup({ routes: {} });

      await expect(service.findPushedImage(IMAGE)).rejects.toMatchObject(NOT_CONFIGURED);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  function imageManifest(config: string, layers: string[]) {
    return { config: { digest: config, size: 1 }, layers: layers.map(digest => ({ digest, size: 1 })) };
  }

  function indexOf(digests: string[]) {
    return { manifests: digests.map(digest => ({ digest, size: 500 })) };
  }

  function manifestResponse(manifest: unknown, { digest, mediaType = OCI_IMAGE }: { digest?: string; mediaType?: string } = {}) {
    return new Response(JSON.stringify(manifest), { headers: { "content-type": mediaType, ...(digest && { "docker-content-digest": digest }) } });
  }

  function blobRoutes(sizes: Record<string, number>, baseUrl = BASE_URL) {
    return Object.fromEntries(Object.entries(sizes).map(([digest, size]) => [`${baseUrl}/blobs/${digest}`, () => blobResponse(size)]));
  }

  function blobResponse(size: number) {
    return new Response(null, { headers: { "content-length": String(size) } });
  }

  function bearerChallenge() {
    return new Response(null, {
      status: 401,
      headers: { "www-authenticate": 'Bearer realm="https://console.test/v1/registry/token",service="registry.example.com",scope="repository:apps/app-1:pull"' }
    });
  }

  function bearerOnly(init: RequestInit | undefined, token: string, answer: () => Response) {
    return new Headers(init?.headers).get("authorization") === `Bearer ${token}` ? answer() : bearerChallenge();
  }

  function authorizationsSentBy(fetchMock: ReturnType<typeof setup>["fetchMock"]) {
    return fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get("authorization") ?? undefined);
  }

  function expectSizeUnknownBecause(logger: ReturnType<typeof setup>["logger"], message: string) {
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "IMAGE_SIZE_UNKNOWN", error: expect.objectContaining({ message }) }));
  }

  function urlsAskedOf(fetchMock: ReturnType<typeof setup>["fetchMock"]) {
    return fetchMock.mock.calls.map(([url]) => String(url));
  }

  function setup(input: {
    host?: string;
    username?: string;
    password?: string;
    insecure?: "true" | "false";
    pullToken?: string;
    tokenAuth?: boolean;
    routes?: Record<string, (init?: RequestInit) => Response>;
  }) {
    const config = envSchema.parse({
      GIT_DEPLOYMENTS_REGISTRY_HOST: input.host,
      GIT_DEPLOYMENTS_REGISTRY_USERNAME: input.username,
      GIT_DEPLOYMENTS_REGISTRY_PASSWORD: input.password,
      GIT_DEPLOYMENTS_REGISTRY_INSECURE: input.insecure
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      init?.signal?.throwIfAborted();

      return input.routes?.[String(url)]?.(init) ?? new Response(null, { status: 404 });
    });
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const registryTokenService = mock<RegistryTokenService>({ isConfigured: input.tokenAuth ?? false });
    registryTokenService.signConsolePullToken.mockResolvedValue(input.pullToken);
    const registryCredentialRepository = mock<RegistryCredentialRepository>();
    const service = new ImageRegistryService(config, registryTokenService, registryCredentialRepository, createLogger);

    return { service, fetchMock, logger, createLogger, registryTokenService, registryCredentialRepository };
  }
});

function digestOf(hexCharacter: string) {
  return `sha256:${hexCharacter.repeat(64)}`;
}
