import { encodeSecp256k1Pubkey, pubkeyToAddress } from "@cosmjs/amino";
import { Random, Secp256k1, Secp256k1Signature, sha256 } from "@cosmjs/crypto";
import { container } from "tsyringe";
import { describe, expect, it, vi } from "vitest";

import { DerivedKeyController } from "@src/controllers/derived-key/derived-key.controller";
import { bootstrap } from "@src/index";
import { bootstrapKeyService, keyServiceApp } from "@src/key-service";
import { AppConfigService } from "@src/services/app-config/app-config.service";
import { TxManagerService } from "@src/services/tx-manager/tx-manager.service";

const DERIVATION_INDEX = 3;

describe(DerivedKeyController.name, () => {
  describe("POST /v1/keys/derived/public-key", () => {
    it("returns the 33-byte public key behind the address the signer gives the wallet at that index", async () => {
      const res = await post("/v1/keys/derived/public-key", { derivationIndex: DERIVATION_INDEX, seedVersion: "v2" });

      expect(res.status).toBe(200);
      const { publicKey } = ((await res.json()) as { data: { publicKey: string } }).data;
      expect(Buffer.from(publicKey, "base64")).toHaveLength(33);
      expect(addressOf(publicKey)).toBe(await signerAddressOf(DERIVATION_INDEX, "v2"));
    });

    it.each(["v3", "v1"])("returns the public key behind the address of the wallet under seed %s, unlike the one under the current seed", async seedVersion => {
      const address = addressOf(await readPublicKey(DERIVATION_INDEX, seedVersion));

      expect(address).toBe(await signerAddressOf(DERIVATION_INDEX, seedVersion));
      expect(address).not.toBe(await signerAddressOf(DERIVATION_INDEX, "v2"));
    });

    it("returns a different public key for each index", async () => {
      const [first, second] = await Promise.all([readPublicKey(1, "v2"), readPublicKey(2, "v2")]);

      expect(addressOf(first)).toBe(await signerAddressOf(1, "v2"));
      expect(addressOf(second)).toBe(await signerAddressOf(2, "v2"));
      expect(first).not.toBe(second);
    });

    it("answers that it holds no such seed for a version it was not given", async () => {
      const res = await post("/v1/keys/derived/public-key", { derivationIndex: DERIVATION_INDEX, seedVersion: "v9" });

      expect(res.status).toBe(501);
      expect(await res.json()).toMatchObject({ message: "This signer holds no derivation seed v9" });
    });

    it("answers nothing without the api key", async () => {
      const res = await post("/v1/keys/derived/public-key", { derivationIndex: DERIVATION_INDEX, seedVersion: "v2" }, unauthorizedHeaders());

      expect(res.status).toBe(401);
    });
  });

  describe("POST /v1/keys/derived/signature", () => {
    it.each(["v2", "v3"])("signs a digest with the key of the wallet at that index under seed %s", async seedVersion => {
      const digest = sha256(Random.getBytes(64));

      const res = await post("/v1/keys/derived/signature", { derivationIndex: DERIVATION_INDEX, seedVersion, digest: Buffer.from(digest).toString("base64") });

      expect(res.status).toBe(200);
      const signature = Buffer.from(((await res.json()) as { data: { signature: string } }).data.signature, "base64");
      expect(signature).toHaveLength(64);
      await expect(isSignedBy(signature, digest, DERIVATION_INDEX, seedVersion)).resolves.toBe(true);
      await expect(isSignedBy(signature, digest, DERIVATION_INDEX + 1, seedVersion)).resolves.toBe(false);
    });

    it("signs nothing in the name of a first-generation wallet, whose seed only answers addresses", async () => {
      const res = await post("/v1/keys/derived/signature", { derivationIndex: DERIVATION_INDEX, seedVersion: "v1", digest: someDigest() });

      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ message: "Derivation seed v1 only answers addresses, so nothing is signed with it" });
    });

    it("refuses to sign a message instead of its digest", async () => {
      const message = Buffer.from("grant everything this wallet holds to akash1someoneelse").toString("base64");

      const res = await post("/v1/keys/derived/signature", { derivationIndex: DERIVATION_INDEX, seedVersion: "v2", digest: message });

      expect(res.status).toBe(400);
    });

    it("signs nothing without the api key", async () => {
      const res = await post(
        "/v1/keys/derived/signature",
        { derivationIndex: DERIVATION_INDEX, seedVersion: "v2", digest: someDigest() },
        unauthorizedHeaders()
      );

      expect(res.status).toBe(401);
    });
  });

  describe("everything else", () => {
    it("answers health checks without the api key", async () => {
      const res = await keyServiceApp.request("/v1/healthz/readiness");

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: { status: "ok" } });
    });

    it.each([
      ["signs no transaction", "POST", "/v1/tx/derived"],
      ["signs no transaction with a funding wallet", "POST", "/v1/tx/funding"],
      ["lists no funding wallet", "GET", "/v1/wallets/funding"],
      ["issues no provider token", "POST", "/v1/wallets/provider-tokens"]
    ])("%s", async (_case, method, path) => {
      const res = await keyServiceApp.request(path, { method, headers: authorizedHeaders(), ...(method === "POST" && { body: JSON.stringify({ data: {} }) }) });

      expect(res.status).toBe(404);
    });
  });

  describe("start", () => {
    it("does not start as a key service on a signer's settings", async () => {
      await expect(bootstrapKeyService()).rejects.toThrow("The key service starts only with SIGNER_ROLE=key-service");
    });

    it("does not start as a signer on a key service's settings", async () => {
      const readSetting = vi.spyOn(container.resolve(AppConfigService), "get").mockReturnValue("key-service");

      await expect(bootstrap()).rejects.toThrow("The signer starts only with SIGNER_ROLE=signer");

      expect(readSetting).toHaveBeenCalledWith("SIGNER_ROLE");
      readSetting.mockRestore();
    });
  });

  function authorizedHeaders() {
    return new Headers({ "Content-Type": "application/json", "x-api-key": container.resolve(AppConfigService).get("ACCESS_API_KEY") });
  }

  function unauthorizedHeaders() {
    return new Headers({ "Content-Type": "application/json" });
  }

  function post(path: string, data: Record<string, unknown>, headers: Headers = authorizedHeaders()) {
    return keyServiceApp.request(path, { method: "POST", body: JSON.stringify({ data }), headers });
  }

  function someDigest() {
    return Buffer.from(sha256(Random.getBytes(64))).toString("base64");
  }

  async function readPublicKey(derivationIndex: number, seedVersion: string) {
    const res = await post("/v1/keys/derived/public-key", { derivationIndex, seedVersion });

    return ((await res.json()) as { data: { publicKey: string } }).data.publicKey;
  }

  function addressOf(publicKey: string) {
    return pubkeyToAddress(encodeSecp256k1Pubkey(Buffer.from(publicKey, "base64")), "akash");
  }

  function signerAddressOf(derivationIndex: number, seedVersion: string) {
    return container.resolve(TxManagerService).getDerivedWalletAddress(derivationIndex, seedVersion);
  }

  async function isSignedBy(signature: Uint8Array, digest: Uint8Array, derivationIndex: number, seedVersion: string) {
    const [{ pubkey }] = await container.resolve(TxManagerService).getDerivedWallet(derivationIndex, seedVersion).getAccounts();

    return await Secp256k1.verifySignature(Secp256k1Signature.fromFixedLength(signature), digest, pubkey);
  }
});
