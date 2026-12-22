import nock from "nock";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";
import { ZodError } from "zod";

import { createForbidPrivateNetworkLookup } from "@src/lib/private-network/private-network";
import { createProviderFetch } from "@src/lib/provider-fetch/provider-fetch";
import type { EnvConfig } from "@src/providers/app-config.provider";
import { ProviderVersionClient } from "./provider-version-client.service";

const HOST_URI = "https://provider.test:8443";

describe(ProviderVersionClient.name, () => {
  beforeAll(() => {
    nock.disableNetConnect();
  });

  afterEach(() => {
    nock.cleanAll();
  });

  afterAll(() => {
    nock.enableNetConnect();
  });

  it("returns the akash and cosmos sdk versions a provider reports", async () => {
    const { client } = setup();
    nock(HOST_URI)
      .get("/version")
      .reply(200, { akash: { version: "0.6.4", cosmosSdkVersion: "0.45.16" } });

    await expect(client.getVersions(HOST_URI)).resolves.toEqual({ akashVersion: "0.6.4", cosmosSdkVersion: "0.45.16" });
  });

  it("reads the cosmos sdk version a provider reports in snake case", async () => {
    const { client } = setup();
    nock(HOST_URI)
      .get("/version")
      .reply(200, { akash: { version: "0.4.6", cosmos_sdk_version: "v0.45.4" } });

    await expect(client.getVersions(HOST_URI)).resolves.toEqual({ akashVersion: "0.4.6", cosmosSdkVersion: "0.45.4" });
  });

  it("strips the v prefix the way the legacy indexer stored versions", async () => {
    const { client } = setup();
    nock(HOST_URI)
      .get("/version")
      .reply(200, { akash: { version: "v0.8.2-rc1", cosmosSdkVersion: "v0.47.13" } });

    await expect(client.getVersions(HOST_URI)).resolves.toEqual({ akashVersion: "0.8.2-rc1", cosmosSdkVersion: "0.47.13" });
  });

  it("returns null for versions that are missing or not semver", async () => {
    const { client } = setup();
    nock(HOST_URI)
      .get("/version")
      .reply(200, { akash: { version: "main-abc123" } });

    await expect(client.getVersions(HOST_URI)).resolves.toEqual({ akashVersion: null, cosmosSdkVersion: null });
  });

  it("asks a plain http provider over http", async () => {
    const { client } = setup();
    nock("http://provider.test:8443")
      .get("/version")
      .reply(200, { akash: { version: "0.6.4" } });

    await expect(client.getVersions("http://provider.test:8443")).resolves.toEqual({ akashVersion: "0.6.4", cosmosSdkVersion: null });
  });

  it("throws when the provider answers with an error status", async () => {
    const { client } = setup();
    nock(HOST_URI).get("/version").reply(502, "bad gateway");

    await expect(client.getVersions(HOST_URI)).rejects.toThrow("Provider version request failed with status code 502");
  });

  it("throws when the response carries no akash section", async () => {
    const { client } = setup();
    nock(HOST_URI)
      .get("/version")
      .reply(200, { kube: { major: "1" } });

    await expect(client.getVersions(HOST_URI)).rejects.toBeInstanceOf(ZodError);
  });

  it("refuses a provider whose host resolves to a private address without calling it", async () => {
    const { client } = setup({ resolvesTo: "10.0.0.7" });
    const scope = nock(HOST_URI)
      .get("/version")
      .reply(200, { akash: { version: "0.6.4" } });

    await expect(client.getVersions(HOST_URI)).rejects.toMatchObject({ code: "EFORBIDDEN" });
    expect(scope.isDone()).toBe(false);
  });

  it("gives up on a provider that answers slower than the request timeout", async () => {
    const { client } = setup({ timeoutMs: 20 });
    nock(HOST_URI)
      .get("/version")
      .delay(200)
      .reply(200, { akash: { version: "0.6.4" } });

    await expect(client.getVersions(HOST_URI)).rejects.toMatchObject({ name: "TimeoutError" });
  });

  function setup(input: { resolvesTo?: string; timeoutMs?: number } = {}) {
    const lookup = createForbidPrivateNetworkLookup((_hostname, _options, callback) =>
      callback(null, [{ address: input.resolvesTo ?? "203.0.113.10", family: 4 }])
    );
    const config = mock<EnvConfig>({ PROVIDER_ENRICHMENT_REQUEST_TIMEOUT_MS: input.timeoutMs ?? 1_000 });
    const client = new ProviderVersionClient(createProviderFetch({ lookup }), config);

    return { client };
  }
});
