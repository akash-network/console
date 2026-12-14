import { describe, expect, it, onTestFinished, vi } from "vitest";

import { envSchema } from "@src/git-deployment/config/env.config";
import { ImageRegistryService } from "./image-registry.service";

const HOST = "registry.example.com";
const IMAGE = { appId: "app-1", buildId: "build-1" };
const DIGEST = "sha256:4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945";
const AMD64_DIGEST = "sha256:0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9";
const ARM64_DIGEST = "sha256:f9e8d7c6b5a40392817f6e5d4c3b2a1f9e8d7c6b5a40392817f6e5d4c3b2a1f0";
const IMAGE_MANIFEST = { config: { size: 1_000 }, layers: [{ size: 10_000 }] };
const MANIFEST_TYPES =
  "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json";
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
    it("returns the image by the digest the registry answers with, and the bytes its config and layers take", async () => {
      const { service, fetchMock } = setup({
        host: HOST,
        username: "pusher",
        password: "hunter2",
        responses: [manifestResponse(200, DIGEST, { config: { size: 7_000 }, layers: [{ size: 30_000_000 }, { size: 4_500_000 }] })]
      });

      const image = await service.findPushedImage(IMAGE);

      expect(image).toEqual({ reference: `registry.example.com/apps/app-1@${DIGEST}`, bytes: 34_507_000 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith("https://registry.example.com/v2/apps/app-1/manifests/build-1", {
        headers: { Accept: MANIFEST_TYPES, Authorization: "Basic cHVzaGVyOmh1bnRlcjI=" },
        signal: expect.any(AbortSignal)
      });
    });

    it("asks a plain HTTP registry over HTTP, without credentials when it has none", async () => {
      const { service, fetchMock } = setup({ host: HOST, insecure: "true", responses: [manifestResponse(200, DIGEST, IMAGE_MANIFEST)] });

      await service.findPushedImage(IMAGE);

      expect(fetchMock).toHaveBeenCalledWith("http://registry.example.com/v2/apps/app-1/manifests/build-1", {
        headers: { Accept: MANIFEST_TYPES },
        signal: expect.any(AbortSignal)
      });
    });

    it("counts every image of a multi-platform index, as the registry stores them all", async () => {
      const { service, fetchMock } = setup({
        host: HOST,
        responses: [
          manifestResponse(200, DIGEST, { manifests: [{ digest: AMD64_DIGEST }, { digest: ARM64_DIGEST }] }),
          manifestResponse(200, AMD64_DIGEST, { config: { size: 1_000 }, layers: [{ size: 20_000 }] }),
          manifestResponse(200, ARM64_DIGEST, { config: { size: 2_000 }, layers: [{ size: 40_000 }] })
        ]
      });

      const image = await service.findPushedImage(IMAGE);

      expect(image).toEqual({ reference: `registry.example.com/apps/app-1@${DIGEST}`, bytes: 63_000 });
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        "https://registry.example.com/v2/apps/app-1/manifests/build-1",
        `https://registry.example.com/v2/apps/app-1/manifests/${AMD64_DIGEST}`,
        `https://registry.example.com/v2/apps/app-1/manifests/${ARM64_DIGEST}`
      ]);
    });

    it("throws when the registry cannot return an image an index names", async () => {
      const { service } = setup({
        host: HOST,
        responses: [manifestResponse(200, DIGEST, { manifests: [{ digest: AMD64_DIGEST }] }), manifestResponse(404)]
      });

      await expect(service.findPushedImage(IMAGE)).rejects.toThrow(`The image registry answered with status 404 for manifest ${AMD64_DIGEST}`);
    });

    it("throws without asking further when an index names something other than a digest", async () => {
      const { service, fetchMock } = setup({
        host: HOST,
        responses: [manifestResponse(200, DIGEST, { manifests: [{ digest: "../../other-app/manifests/latest" }] })]
      });

      await expect(service.findPushedImage(IMAGE)).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("throws when a manifest gives a layer no size", async () => {
      const { service } = setup({ host: HOST, responses: [manifestResponse(200, DIGEST, { layers: [{ digest: AMD64_DIGEST }] })] });

      await expect(service.findPushedImage(IMAGE)).rejects.toThrow();
    });

    it("returns undefined when the build pushed no image", async () => {
      const { service } = setup({ host: HOST, responses: [manifestResponse(404)] });

      expect(await service.findPushedImage(IMAGE)).toBeUndefined();
    });

    it("throws when the registry fails", async () => {
      const { service } = setup({ host: HOST, responses: [manifestResponse(500, DIGEST)] });

      await expect(service.findPushedImage(IMAGE)).rejects.toThrow("The image registry answered with status 500 for build build-1");
    });

    it("throws when the registry answers without a digest", async () => {
      const { service } = setup({ host: HOST, responses: [manifestResponse(200, undefined, IMAGE_MANIFEST)] });

      await expect(service.findPushedImage(IMAGE)).rejects.toThrow("The image registry answered with status 200 for build build-1");
    });

    it("throws a 503 without asking anyone when there is no registry", async () => {
      const { service, fetchMock } = setup({ responses: [manifestResponse(200, DIGEST, IMAGE_MANIFEST)] });

      await expect(service.findPushedImage(IMAGE)).rejects.toMatchObject(NOT_CONFIGURED);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  function manifestResponse(status: number, digest?: string, manifest?: unknown) {
    return new Response(manifest === undefined ? null : JSON.stringify(manifest), {
      status,
      headers: digest ? { "docker-content-digest": digest } : {}
    });
  }

  function setup(input: { host?: string; username?: string; password?: string; insecure?: "true" | "false"; responses?: Response[] }) {
    const config = envSchema.parse({
      GIT_DEPLOYMENTS_REGISTRY_HOST: input.host,
      GIT_DEPLOYMENTS_REGISTRY_USERNAME: input.username,
      GIT_DEPLOYMENTS_REGISTRY_PASSWORD: input.password,
      GIT_DEPLOYMENTS_REGISTRY_INSECURE: input.insecure
    });
    const fetchMock = vi.spyOn(globalThis, "fetch");
    input.responses?.forEach(response => fetchMock.mockResolvedValueOnce(response));
    onTestFinished(() => fetchMock.mockRestore());
    const service = new ImageRegistryService(config);

    return { service, fetchMock };
  }
});
