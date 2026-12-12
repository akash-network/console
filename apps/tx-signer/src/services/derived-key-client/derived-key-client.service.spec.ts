import nock from "nock";
import { readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { describe, expect, it, onTestFinished } from "vitest";
import { mock } from "vitest-mock-extended";

import type { LoggerService } from "@src/providers/logging.provider";
import type { AppConfigService } from "@src/services/app-config/app-config.service";
import { DerivedKeyClientService, type ProviderTokenTerms } from "./derived-key-client.service";

import { createThrowawayCertificate } from "@test/services/throwaway-certificate";

const KEY_SERVICE_URL = "http://tx-signer-key-service.custody.svc:3091";
const API_KEY = "key-service-api-key-0000000000000000";
const KEY = { derivationIndex: 12, seedVersion: "v3" };
const PUBLIC_KEY = Uint8Array.from({ length: 33 }, (_, position) => position + 2);
const SIGNATURE = Uint8Array.from({ length: 64 }, (_, position) => 255 - position);
const DIGEST = Uint8Array.from({ length: 32 }, (_, position) => position * 3);
const TRANSACTION = {
  chainId: "akashnet-2",
  accountNumber: "9007199254740993",
  bodyBytes: Uint8Array.from({ length: 48 }, (_, position) => position * 5),
  authInfoBytes: Uint8Array.from({ length: 24 }, (_, position) => 250 - position)
};
const TERMS = { leases: { access: "scoped", scope: ["status", "logs"] }, ttl: 45 } satisfies ProviderTokenTerms;
const TOKEN = "eyJhbGciOiJFUzI1NktBRFIzNiJ9.eyJpc3MiOiJha2FzaDEifQ.c2lnbmF0dXJl-_0";

describe(DerivedKeyClientService.name, () => {
  describe("getCompressedPublicKey", () => {
    it("asks the key service for the public key of the wallet, with the api key", async () => {
      const { client } = setup();
      const keyService = nock(KEY_SERVICE_URL, { reqheaders: { "x-api-key": API_KEY, "content-type": "application/json" } })
        .post("/v1/keys/derived/public-key", { data: KEY })
        .reply(200, { data: { publicKey: Buffer.from(PUBLIC_KEY).toString("base64") } });

      await expect(client.getCompressedPublicKey(KEY)).resolves.toEqual(PUBLIC_KEY);

      expect(keyService.isDone()).toBe(true);
    });

    it.each([
      ["a public key of the wrong length", { data: { publicKey: Buffer.from(PUBLIC_KEY.slice(1)).toString("base64") } }],
      ["no public key", { data: {} }]
    ])("refuses an answer with %s", async (_case, answer) => {
      const { client } = setup();
      nock(KEY_SERVICE_URL).post("/v1/keys/derived/public-key").reply(200, answer);

      await expect(client.getCompressedPublicKey(KEY)).rejects.toThrow();
    });
  });

  describe("signSha256Digest", () => {
    it("asks the key service to sign the digest with the key of the wallet, with the api key", async () => {
      const { client } = setup();
      const keyService = nock(KEY_SERVICE_URL, { reqheaders: { "x-api-key": API_KEY, "content-type": "application/json" } })
        .post("/v1/keys/derived/signature", { data: { ...KEY, digest: Buffer.from(DIGEST).toString("base64") } })
        .reply(200, { data: { signature: Buffer.from(SIGNATURE).toString("base64") } });

      await expect(client.signSha256Digest(KEY, DIGEST)).resolves.toEqual(SIGNATURE);

      expect(keyService.isDone()).toBe(true);
    });

    it.each([
      ["a signature of the wrong length", { data: { signature: Buffer.from(SIGNATURE.slice(1)).toString("base64") } }],
      ["no signature", { data: {} }]
    ])("refuses an answer with %s", async (_case, answer) => {
      const { client } = setup();
      nock(KEY_SERVICE_URL).post("/v1/keys/derived/signature").reply(200, answer);

      await expect(client.signSha256Digest(KEY, DIGEST)).rejects.toThrow();
    });
  });

  describe("signTransaction", () => {
    it("hands the key service the whole transaction to sign with the key of the wallet, with the api key", async () => {
      const { client } = setup();
      const keyService = nock(KEY_SERVICE_URL, { reqheaders: { "x-api-key": API_KEY, "content-type": "application/json" } })
        .post("/v1/tx/derived/sign", {
          data: {
            ...KEY,
            chainId: TRANSACTION.chainId,
            accountNumber: TRANSACTION.accountNumber,
            bodyBytes: Buffer.from(TRANSACTION.bodyBytes).toString("base64"),
            authInfoBytes: Buffer.from(TRANSACTION.authInfoBytes).toString("base64")
          }
        })
        .reply(200, { data: { signature: Buffer.from(SIGNATURE).toString("base64") } });

      await expect(client.signTransaction(KEY, TRANSACTION)).resolves.toEqual(SIGNATURE);

      expect(keyService.isDone()).toBe(true);
    });

    it.each([
      ["a signature of the wrong length", { data: { signature: Buffer.from(SIGNATURE.slice(1)).toString("base64") } }],
      ["no signature", { data: {} }]
    ])("refuses an answer with %s", async (_case, answer) => {
      const { client } = setup();
      nock(KEY_SERVICE_URL).post("/v1/tx/derived/sign").reply(200, answer);

      await expect(client.signTransaction(KEY, TRANSACTION)).rejects.toThrow();
    });

    it("passes on why the key service does not sign the transaction, in its own wording", async () => {
      const { client } = setup();
      const message = "The transaction is not one this signer signs (rule message-type)";
      nock(KEY_SERVICE_URL).post("/v1/tx/derived/sign").reply(403, { message });

      await expect(client.signTransaction(KEY, TRANSACTION)).rejects.toMatchObject({ status: 403, message });
    });
  });

  describe("issueProviderToken", () => {
    it("asks the key service for a token with the access and lifetime wanted, in the name of the wallet, with the api key", async () => {
      const { client } = setup();
      const keyService = nock(KEY_SERVICE_URL, { reqheaders: { "x-api-key": API_KEY, "content-type": "application/json" } })
        .post("/v1/provider-tokens", { data: { ...KEY, leases: TERMS.leases, ttl: TERMS.ttl } })
        .reply(200, { data: { token: TOKEN } });

      await expect(client.issueProviderToken(KEY, TERMS)).resolves.toBe(TOKEN);

      expect(keyService.isDone()).toBe(true);
    });

    it.each([
      ["no token", { data: {} }],
      ["a token of two parts", { data: { token: "header.payload" } }],
      ["a token of four parts", { data: { token: `${TOKEN}.more` } }],
      ["a token with an empty part", { data: { token: "header..signature" } }],
      ["text around a token", { data: { token: `Bearer ${TOKEN}` } }],
      ["a token followed by more text", { data: { token: `${TOKEN} ` } }]
    ])("refuses an answer with %s", async (_case, answer) => {
      const { client } = setup();
      nock(KEY_SERVICE_URL).post("/v1/provider-tokens").reply(200, answer);

      await expect(client.issueProviderToken(KEY, TERMS)).rejects.toThrow();
    });
  });

  describe("when the key service refuses", () => {
    it.each([
      [403, "Derivation seed v1 only answers addresses, so nothing is signed with it"],
      [501, "This signer holds no derivation seed v9"],
      [503, "Derivation seed v3 is not decrypted yet"]
    ])("passes a %i on with the key service\x27s own wording", async (status, message) => {
      const { client } = setup();
      nock(KEY_SERVICE_URL).post("/v1/keys/derived/signature").reply(status, { message });

      await expect(client.signSha256Digest(KEY, DIGEST)).rejects.toMatchObject({ status, message });
    });

    it.each([400, 401, 404, 500])("answers 502 to a %i, which no caller of the signer can act on, and logs it", async status => {
      const { client, logger } = setup();
      nock(KEY_SERVICE_URL).post("/v1/keys/derived/public-key").reply(status, { message: "Invalid or missing API key" });

      await expect(client.getCompressedPublicKey(KEY)).rejects.toMatchObject({
        status: 502,
        message: `The key service that signs for user wallets answered ${status}`
      });

      expect(logger.error).toHaveBeenCalledWith({ event: "KEY_SERVICE_REFUSED", path: "/v1/keys/derived/public-key", status });
    });

    it.each([403, 503])("answers 502 to a %i that does not say why", async status => {
      const { client } = setup();
      nock(KEY_SERVICE_URL).post("/v1/keys/derived/public-key").reply(status, "upstream connect error");

      await expect(client.getCompressedPublicKey(KEY)).rejects.toMatchObject({ status: 502 });
    });
  });

  describe("when the key service cannot be reached", () => {
    it("answers 503 and logs why", async () => {
      const { client, logger } = setup();
      const failure = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
      nock(KEY_SERVICE_URL).post("/v1/keys/derived/signature").replyWithError(failure);

      await expect(client.signSha256Digest(KEY, DIGEST)).rejects.toMatchObject({
        status: 503,
        message: "The key service that signs for user wallets could not be reached"
      });

      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "KEY_SERVICE_UNREACHABLE", path: "/v1/keys/derived/signature" }));
    });
  });

  describe("when the signer is pointed at no key service", () => {
    it.each(["DERIVED_KEY_SERVICE_URL", "DERIVED_KEY_SERVICE_API_KEY"] as const)("refuses to ask without %s", async missing => {
      const { client } = setup({ missing });

      await expect(client.getCompressedPublicKey(KEY)).rejects.toThrow(`${missing} is required to ask a key service for user wallet keys`);
    });
  });

  describe("when the key service admits only clients it knows", () => {
    it("reaches it with the certificate and authorities its settings name", async () => {
      const { url, serverCertificate, clientCertificate } = await setupMutualTlsKeyService();
      const { client } = setup({
        settings: {
          DERIVED_KEY_SERVICE_URL: url,
          DERIVED_KEY_SERVICE_CA_FILE: serverCertificate.certFile,
          DERIVED_KEY_SERVICE_CLIENT_CERT_FILE: clientCertificate.certFile,
          DERIVED_KEY_SERVICE_CLIENT_KEY_FILE: clientCertificate.keyFile
        }
      });

      await expect(client.getCompressedPublicKey(KEY)).resolves.toEqual(PUBLIC_KEY);
    });

    it("answers 503 when its settings name no certificate to show", async () => {
      const { url, serverCertificate } = await setupMutualTlsKeyService();
      const { client } = setup({ settings: { DERIVED_KEY_SERVICE_URL: url, DERIVED_KEY_SERVICE_CA_FILE: serverCertificate.certFile } });

      await expect(client.getCompressedPublicKey(KEY)).rejects.toMatchObject({ status: 503 });
    });

    async function setupMutualTlsKeyService() {
      const serverCertificate = createThrowawayCertificate("serverAuth");
      const clientCertificate = createThrowawayCertificate("clientAuth");
      const keyService = createServer(
        {
          cert: readFileSync(serverCertificate.certFile),
          key: readFileSync(serverCertificate.keyFile),
          ca: [readFileSync(clientCertificate.certFile)],
          requestCert: true,
          rejectUnauthorized: true
        },
        (_request, response) => {
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ data: { publicKey: Buffer.from(PUBLIC_KEY).toString("base64") } }));
        }
      );
      await new Promise<void>(resolve => keyService.listen(0, "127.0.0.1", resolve));
      onTestFinished(() => {
        keyService.closeAllConnections();
        keyService.close();
        rmSync(serverCertificate.directory, { recursive: true });
        rmSync(clientCertificate.directory, { recursive: true });
      });

      return { url: `https://127.0.0.1:${(keyService.address() as AddressInfo).port}`, serverCertificate, clientCertificate };
    }
  });

  function setup(input: { missing?: "DERIVED_KEY_SERVICE_URL" | "DERIVED_KEY_SERVICE_API_KEY"; settings?: Record<string, unknown> } = {}) {
    const settings: Record<string, unknown> = { DERIVED_KEY_SERVICE_URL: KEY_SERVICE_URL, DERIVED_KEY_SERVICE_API_KEY: API_KEY, ...input.settings };
    if (input.missing) delete settings[input.missing];
    const config = mock<AppConfigService>();
    config.get.mockImplementation(((setting: string) => settings[setting]) as AppConfigService["get"]);
    const logger = mock<LoggerService>();

    return { client: new DerivedKeyClientService(config, logger), logger };
  }
});
