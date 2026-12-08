import { describe, expect, it, onTestFinished, vi } from "vitest";

import { envSchema } from "@src/git-deployment/config/env.config";
import { ImageRegistryService } from "./image-registry.service";

const HOST = "registry.example.com";
const IMAGE = { appId: "app-1", buildId: "build-1" };
const DIGEST = "sha256:4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945";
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
    it("returns the image by the digest the registry answers with", async () => {
      const { service, fetchMock } = setup({ host: HOST, username: "pusher", password: "hunter2", response: manifestResponse(200, DIGEST) });

      const image = await service.findPushedImage(IMAGE);

      expect(image).toBe(`registry.example.com/apps/app-1@${DIGEST}`);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith("https://registry.example.com/v2/apps/app-1/manifests/build-1", {
        method: "HEAD",
        headers: { Accept: MANIFEST_TYPES, Authorization: "Basic cHVzaGVyOmh1bnRlcjI=" },
        signal: expect.any(AbortSignal)
      });
    });

    it("asks a plain HTTP registry over HTTP, without credentials when it has none", async () => {
      const { service, fetchMock } = setup({ host: HOST, insecure: "true", response: manifestResponse(200, DIGEST) });

      await service.findPushedImage(IMAGE);

      expect(fetchMock).toHaveBeenCalledWith("http://registry.example.com/v2/apps/app-1/manifests/build-1", {
        method: "HEAD",
        headers: { Accept: MANIFEST_TYPES },
        signal: expect.any(AbortSignal)
      });
    });

    it("returns undefined when the build pushed no image", async () => {
      const { service } = setup({ host: HOST, response: manifestResponse(404) });

      expect(await service.findPushedImage(IMAGE)).toBeUndefined();
    });

    it("throws when the registry fails", async () => {
      const { service } = setup({ host: HOST, response: manifestResponse(500, DIGEST) });

      await expect(service.findPushedImage(IMAGE)).rejects.toThrow("The image registry answered with status 500 for build build-1");
    });

    it("throws when the registry answers without a digest", async () => {
      const { service } = setup({ host: HOST, response: manifestResponse(200) });

      await expect(service.findPushedImage(IMAGE)).rejects.toThrow("The image registry answered with status 200 for build build-1");
    });

    it("throws a 503 without asking anyone when there is no registry", async () => {
      const { service, fetchMock } = setup({ response: manifestResponse(200, DIGEST) });

      await expect(service.findPushedImage(IMAGE)).rejects.toMatchObject(NOT_CONFIGURED);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  function manifestResponse(status: number, digest?: string) {
    return new Response(null, { status, headers: digest ? { "docker-content-digest": digest } : {} });
  }

  function setup(input: { host?: string; username?: string; password?: string; insecure?: "true" | "false"; response?: Response }) {
    const config = envSchema.parse({
      GIT_DEPLOYMENTS_REGISTRY_HOST: input.host,
      GIT_DEPLOYMENTS_REGISTRY_USERNAME: input.username,
      GIT_DEPLOYMENTS_REGISTRY_PASSWORD: input.password,
      GIT_DEPLOYMENTS_REGISTRY_INSECURE: input.insecure
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(input.response ?? manifestResponse(404));
    onTestFinished(() => fetchMock.mockRestore());
    const service = new ImageRegistryService(config);

    return { service, fetchMock };
  }
});
