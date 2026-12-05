import { mock } from "@akashnetwork/dev-config/test/mock";
import type { HttpClient } from "@akashnetwork/http-sdk";
import { describe, expect, it, vi } from "bun:test";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";

import { cacheEngine } from "@src/caching/helpers";
import type { CreateLogger } from "@src/core";
import { envSchema } from "../../config/env.config";
import type { Jwks } from "../jwt-verify";
import { detectGpuArch, extractAttestationResult, extractDeviceTokens, extractEat, NvidiaGpuService, splitGpuReport } from "./nvidia-gpu.service";

const FAKE_CERT_PEM = "-----BEGIN CERTIFICATE-----\nMIIBfakecert\n-----END CERTIFICATE-----\n";

describe(NvidiaGpuService.name, () => {
  describe(splitGpuReport.name, () => {
    it("splits the report into binary evidence and the trailing PEM cert chain", () => {
      const evidence = Buffer.from("spdm-evidence-bytes");
      const report = Buffer.concat([evidence, Buffer.from(FAKE_CERT_PEM)]);

      const split = splitGpuReport(report);

      expect(split?.evidence).toEqual(evidence);
      expect(split?.certChainPem.startsWith("-----BEGIN CERTIFICATE-----")).toBe(true);
    });

    it("returns null when the report has no embedded certificate", () => {
      expect(splitGpuReport(Buffer.from("no-cert-here"))).toBeNull();
    });
  });

  describe(detectGpuArch.name, () => {
    it("detects Blackwell from a GB2xx marker", () => {
      expect(detectGpuArch(Buffer.from("...GB202..."))).toBe("BLACKWELL");
    });

    it("defaults to Hopper", () => {
      expect(detectGpuArch(Buffer.from("...H100..."))).toBe("HOPPER");
    });
  });

  describe(extractEat.name, () => {
    it("reads the token from a string or the first tuple element", () => {
      expect(extractEat("jwt-token")).toBe("jwt-token");
      expect(extractEat(["overall-token", { "GPU-0": "x" }])).toBe("overall-token");
      expect(extractEat({ unexpected: true })).toBeNull();
    });

    it('reads the token from the live `["JWT", token]`-tagged tuple form', () => {
      expect(extractEat([["JWT", "overall-token"], { "GPU-0": "device-token" }])).toBe("overall-token");
    });

    it('reads the token from a bare `["JWT", token]` tuple (not the tag)', () => {
      expect(extractEat(["JWT", "bare-token"])).toBe("bare-token");
    });
  });

  describe(extractDeviceTokens.name, () => {
    it("extracts the per-device EAT strings from the GPU map", () => {
      expect(extractDeviceTokens([["JWT", "overall"], { "GPU-0": "d0", "GPU-1": "d1" }])).toEqual(["d0", "d1"]);
    });

    it("returns an empty list for shapes without a device map", () => {
      expect(extractDeviceTokens("just-a-string")).toEqual([]);
      expect(extractDeviceTokens(["overall"])).toEqual([]);
    });
  });

  describe(extractAttestationResult.name, () => {
    it("reads boolean and string result claims, and is undefined when absent", () => {
      expect(extractAttestationResult({ "x-nvidia-overall-att-result": true })).toBe(true);
      expect(extractAttestationResult({ measres: "success" })).toBe(true);
      expect(extractAttestationResult({ measres: "comparison-failed" })).toBe(false);
      expect(extractAttestationResult({ unrelated: 1 })).toBeUndefined();
    });
  });

  describe("verify", () => {
    it("returns valid when NRAS attests the GPU and the EAT verifies", async () => {
      const { token, jwks } = await signEat({ "x-nvidia-overall-att-result": true, eat_nonce: gpuNonceHex() });
      const { service, httpClient } = setup({ eat: token, jwks });

      const verdict = await service.verify({ deviceIndex: 0, report: gpuReport(), nonce: nonce64() });

      expect(verdict).toMatchObject({ kind: "gpu", device_index: 0, vendor: "nvidia", status: "valid" });
      const [path, body] = httpClient.post.mock.calls[0];
      expect(path).toBe("/v3/attest/gpu");
      expect((body as { nonce: string }).nonce).toHaveLength(64); // 32 bytes hex
      expect((body as { evidence_list: unknown[] }).evidence_list).toHaveLength(1);
    });

    it("returns invalid when NRAS rejects the GPU evidence", async () => {
      const { token, jwks } = await signEat({ "x-nvidia-overall-att-result": false, eat_nonce: gpuNonceHex() });
      const { service } = setup({ eat: token, jwks });

      const verdict = await service.verify({ deviceIndex: 1, report: gpuReport(), nonce: nonce64() });

      expect(verdict).toMatchObject({ device_index: 1, status: "invalid" });
    });

    it("returns unverifiable without calling NRAS when the report has no certificate", async () => {
      const { service, httpClient } = setup({});

      const verdict = await service.verify({ deviceIndex: 0, report: Buffer.from("no-cert").toString("base64"), nonce: nonce64() });

      expect(verdict.status).toBe("unverifiable");
      expect(httpClient.post).not.toHaveBeenCalled();
    });

    it("returns unverifiable when the EAT signature cannot be verified against the JWKS", async () => {
      const { token } = await signEat({ "x-nvidia-overall-att-result": true });
      const { jwks: otherJwks } = await signEat({}); // unrelated key set
      const { service } = setup({ eat: token, jwks: otherJwks });

      const verdict = await service.verify({ deviceIndex: 0, report: gpuReport(), nonce: nonce64() });

      expect(verdict.status).toBe("unverifiable");
    });

    it("returns unverifiable when the EAT carries no recognizable result claim", async () => {
      const { token, jwks } = await signEat({ "x-nvidia-ver": "3.0", eat_nonce: gpuNonceHex() });
      const { service } = setup({ eat: token, jwks });

      const verdict = await service.verify({ deviceIndex: 0, report: gpuReport(), nonce: nonce64() });

      expect(verdict.status).toBe("unverifiable");
    });

    it("returns unverifiable when the EAT omits the nonce binding", async () => {
      const { token, jwks } = await signEat({ "x-nvidia-overall-att-result": true }); // no eat_nonce
      const { service } = setup({ eat: token, jwks });

      const verdict = await service.verify({ deviceIndex: 0, report: gpuReport(), nonce: nonce64() });

      expect(verdict.status).toBe("unverifiable");
      expect(verdict.detail).toMatch(/nonce binding|eat_nonce/i);
    });

    it("propagates NRAS transport errors so the orchestrator can mark the report unverifiable", async () => {
      const { service, httpClient } = setup({});
      httpClient.post.mockRejectedValue(new Error("NRAS unreachable"));

      await expect(service.verify({ deviceIndex: 0, report: gpuReport(), nonce: nonce64() })).rejects.toThrow("NRAS unreachable");
    });

    it('reads the verdict from the live `[["JWT", overall], { "GPU-0": ... }]` response shape', async () => {
      const { data, jwks } = signResponse({ overall: { "x-nvidia-overall-att-result": true, eat_nonce: gpuNonceHex() } });
      const { service } = setup({ data, jwks });

      const verdict = await service.verify({ deviceIndex: 0, report: gpuReport(), nonce: nonce64() });

      expect(verdict.status).toBe("valid");
    });

    it("returns unverifiable (not invalid) when NRAS rejects the submission via a per-device error token", async () => {
      // Mirrors the real INVALID_CERTIFICATE_CHAIN case: overall result false + a structured device error.
      const { data, jwks } = signResponse({
        overall: { "x-nvidia-overall-att-result": false },
        device: { "x-nvidia-error-details": { code: 4007, message: "INVALID_CERTIFICATE_CHAIN", description: "Invalid Certificate" } }
      });
      const { service } = setup({ data, jwks });

      const verdict = await service.verify({ deviceIndex: 0, report: gpuReport(), nonce: nonce64() });

      expect(verdict.status).toBe("unverifiable");
      expect(verdict.detail).toMatch(/INVALID_CERTIFICATE_CHAIN/);
    });

    it("returns invalid when the EAT nonce is not bound to the request nonce", async () => {
      const { data, jwks } = signResponse({ overall: { "x-nvidia-overall-att-result": true, eat_nonce: "deadbeef" } });
      const { service } = setup({ data, jwks });

      const verdict = await service.verify({ deviceIndex: 0, report: gpuReport(), nonce: nonce64() });

      expect(verdict).toMatchObject({ status: "invalid", checks: { nonceMatch: false } });
    });

    it("fetches NVIDIA's JWKS once when verifying several GPUs", async () => {
      const { token, jwks } = await signEat({ "x-nvidia-overall-att-result": true, eat_nonce: gpuNonceHex() });
      const { service, httpClient } = setup({ eat: token, jwks });

      const verdicts = await Promise.all([0, 1, 2].map(deviceIndex => service.verify({ deviceIndex, report: gpuReport(), nonce: nonce64() })));
      await service.verify({ deviceIndex: 3, report: gpuReport(), nonce: nonce64() });

      expect(verdicts.map(verdict => verdict.status)).toEqual(["valid", "valid", "valid"]);
      expect(httpClient.post).toHaveBeenCalledTimes(4);
      expect(httpClient.get).toHaveBeenCalledTimes(1);
      expect(httpClient.get).toHaveBeenCalledWith(envSchema.parse({}).NVIDIA_NRAS_JWKS_URL);
    });

    it("keeps reusing the fetched JWKS for an hour and refreshes it after that", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const { token, jwks } = await signEat({ "x-nvidia-overall-att-result": true, eat_nonce: gpuNonceHex() });
        const { service, httpClient } = setup({ eat: token, jwks });
        const startedAt = Date.now();

        await service.verify({ deviceIndex: 0, report: gpuReport(), nonce: nonce64() });
        vi.setSystemTime(startedAt + 59 * 60 * 1000);
        await service.verify({ deviceIndex: 0, report: gpuReport(), nonce: nonce64() });
        const fetchesWithinTheHour = httpClient.get.mock.calls.length;
        vi.setSystemTime(startedAt + 61 * 60 * 1000);
        await service.verify({ deviceIndex: 0, report: gpuReport(), nonce: nonce64() });

        expect(fetchesWithinTheHour).toBe(1);
        expect(httpClient.get).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("creates the logger with the service context", () => {
    const { createLogger } = setup({});

    expect(createLogger).toHaveBeenCalledWith({ context: NvidiaGpuService.name });
  });

  function setup(input: { eat?: string; jwks?: Jwks; data?: unknown }) {
    cacheEngine.clearAllKeyInCache();
    const httpClient = mock<HttpClient>();
    if (input.data !== undefined) httpClient.post.mockResolvedValue({ data: input.data });
    else if (input.eat) httpClient.post.mockResolvedValue({ data: input.eat });
    if (input.jwks) httpClient.get.mockResolvedValue({ data: input.jwks });
    const createLogger = vi.fn<CreateLogger>(() => mock<ReturnType<CreateLogger>>());
    const service = new NvidiaGpuService(httpClient, envSchema.parse({}), createLogger);
    return { service, httpClient, createLogger };
  }
});

/** Builds a live-shaped NRAS response `[["JWT", overall], { "GPU-0": device }]` with both tokens under one JWKS. */
function signResponse(claims: { overall: Record<string, unknown>; device?: Record<string, unknown> }): { data: unknown; jwks: Jwks } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-384" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const sign = (payload: Record<string, unknown>) => jwt.sign(payload, pem, { algorithm: "ES384", keyid: "nras-test" });
  const map: Record<string, string> = { "GPU-0": sign(claims.device ?? { measurements: "ok" }) };
  const jwk = publicKey.export({ format: "jwk" });
  return { data: [["JWT", sign(claims.overall)], map], jwks: { keys: [{ ...jwk, kid: "nras-test", alg: "ES384" }] } };
}

function gpuReport(): string {
  return Buffer.concat([Buffer.from("GB202-spdm-evidence"), Buffer.from(FAKE_CERT_PEM)]).toString("base64");
}

function nonce64(): string {
  return Buffer.alloc(64, 0x5a).toString("base64");
}

/** The GPU challenge NRAS echoes as `eat_nonce`: the first 32 bytes of the tenant nonce, hex-encoded. */
function gpuNonceHex(): string {
  return Buffer.from(nonce64(), "base64").subarray(0, 32).toString("hex");
}

function signEat(claims: Record<string, unknown>): { token: string; jwks: Jwks } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-384" });
  const token = jwt.sign(claims, privateKey.export({ type: "pkcs8", format: "pem" }), { algorithm: "ES384", keyid: "nras-test" });
  const jwk = publicKey.export({ format: "jwk" });
  return { token, jwks: { keys: [{ ...jwk, kid: "nras-test", alg: "ES384" }] } };
}
