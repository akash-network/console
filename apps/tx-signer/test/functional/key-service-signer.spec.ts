import type { JwtTokenPayload } from "@akashnetwork/chain-sdk";
import { makeSignDoc as makeAminoSignDoc, serializeSignDoc } from "@cosmjs/amino";
import { Random, Secp256k1, Secp256k1Signature, sha256 } from "@cosmjs/crypto";
import { toBase64, toUtf8 } from "@cosmjs/encoding";
import { makeSignDoc } from "@cosmjs/proto-signing";
import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { container } from "tsyringe";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { envSchema } from "@src/config/env.config";
import { keyServiceApp } from "@src/key-service";
import type { LoggerService } from "@src/providers/logging.provider";
import { AppConfigService } from "@src/services/app-config/app-config.service";
import { DerivationSeedService } from "@src/services/derivation-seed/derivation-seed.service";
import { DerivedKeyClientService } from "@src/services/derived-key-client/derived-key-client.service";
import { DerivedWalletService } from "@src/services/derived-wallet/derived-wallet.service";
import { ProviderTokenService } from "@src/services/provider-token/provider-token.service";
import { TxManagerService } from "@src/services/tx-manager/tx-manager.service";

const DERIVATION_INDEX = 3;
const SEED_SETTINGS = ["DERIVATION_WALLET_MNEMONIC_V1", "DERIVATION_WALLET_MNEMONIC_V2", "DERIVATION_WALLET_SEEDS_ENCRYPTED", "DERIVATION_SEED_KMS_KEY"];

describe("a signer pointed at a key service", () => {
  it.each(["v2", "v3", "v1"])("gives a wallet under seed %s the address the seed-holding signer gives it", async seedVersion => {
    const { signer, seedHoldingSigner } = await setup();

    await expect(signer.getDerivedWalletAddress(DERIVATION_INDEX, seedVersion)).resolves.toBe(
      await seedHoldingSigner.getDerivedWalletAddress(DERIVATION_INDEX, seedVersion)
    );
  });

  it.each(["v2", "v3"])("signs a transaction under seed %s exactly as the seed-holding signer signs it", async seedVersion => {
    const { signer, seedHoldingSigner } = await setup();
    const address = await seedHoldingSigner.getDerivedWalletAddress(DERIVATION_INDEX, seedVersion);
    const doc = makeSignDoc(Random.getBytes(48), Random.getBytes(24), "akashnet-2", 7);

    const response = await signer.getDerivedWallet(DERIVATION_INDEX, seedVersion).signDirect(address, doc);

    expect(response).toEqual(await seedHoldingSigner.getDerivedWallet(DERIVATION_INDEX, seedVersion).signDirect(address, doc));
  });

  it("issues a provider token the wallet\x27s key signed", async () => {
    const { tokens, seedHoldingSigner } = await setup();
    const [{ address, pubkey }] = await seedHoldingSigner.getDerivedWallet(DERIVATION_INDEX).getAccounts();

    const token = await tokens.issue({ derivationIndex: DERIVATION_INDEX, leases: { access: "full" }, ttl: 120 });

    const [header, payload, signature] = token.split(".");
    expect((JSON.parse(Buffer.from(payload, "base64url").toString()) as JwtTokenPayload).iss).toBe(address);
    const signedData = { type: "sign/MsgSignData", value: { signer: address, data: toBase64(toUtf8(`${header}.${payload}`)) } };
    const digest = sha256(serializeSignDoc(makeAminoSignDoc([signedData], { gas: "0", amount: [] }, "", "", "0", "0")));
    expect(await Secp256k1.verifySignature(Secp256k1Signature.fromFixedLength(Buffer.from(signature, "base64url")), digest, pubkey)).toBe(true);
  });

  it("holds no derivation seed of its own", async () => {
    const { signerSeeds } = await setup();
    await signerSeeds.load();

    expect(() => signerSeeds.deriveWallet(DERIVATION_INDEX, "v2")).toThrow("This signer holds no derivation seed v2");
  });

  it("signs nothing with a first-generation seed, without asking the key service", async () => {
    const { signer } = await setup();

    expect(() => signer.getDerivedWallet(DERIVATION_INDEX, "v1")).toThrow(
      expect.objectContaining({ status: 403, message: "Derivation seed v1 only answers addresses, so nothing is signed with it" })
    );
  });

  it("passes on that the key service holds no seed of the version asked for", async () => {
    const { signer } = await setup();

    await expect(signer.getDerivedWalletAddress(DERIVATION_INDEX, "v9")).rejects.toMatchObject({
      status: 501,
      message: "This signer holds no derivation seed v9"
    });
  });

  it("answers 502 when the key service does not accept its api key", async () => {
    const { signer } = await setup({ apiKey: "not-the-api-key-of-the-key-service-0000" });

    await expect(signer.getDerivedWalletAddress(DERIVATION_INDEX)).rejects.toMatchObject({
      status: 502,
      message: "The key service that signs for user wallets answered 401"
    });
  });

  it("answers 503 while the key service is down, and signs again once it is back", async () => {
    const { signer, seedHoldingSigner, stopKeyService, startKeyService } = await setup();
    await stopKeyService();

    await expect(signer.getDerivedWalletAddress(DERIVATION_INDEX)).rejects.toMatchObject({
      status: 503,
      message: "The key service that signs for user wallets could not be reached"
    });

    await startKeyService();
    await expect(signer.getDerivedWalletAddress(DERIVATION_INDEX)).resolves.toBe(await seedHoldingSigner.getDerivedWalletAddress(DERIVATION_INDEX));
  });

  async function setup(input: { apiKey?: string } = {}) {
    const seedHoldingSigner = container.resolve(TxManagerService);
    const keyServiceApiKey = container.resolve(AppConfigService).get("ACCESS_API_KEY");
    let keyService = await listen(0);
    const { port } = keyService.address() as AddressInfo;
    onTestFinished(() => void keyService.close());

    const signerEnv = Object.fromEntries(Object.entries(process.env).filter(([setting]) => !SEED_SETTINGS.includes(setting)));
    const signerConfig = new AppConfigService(
      envSchema.parse({ ...signerEnv, DERIVED_KEY_SERVICE_URL: `http://127.0.0.1:${port}`, DERIVED_KEY_SERVICE_API_KEY: input.apiKey ?? keyServiceApiKey })
    );
    const logger = mock<LoggerService>();
    const signerSeeds = new DerivationSeedService(signerConfig, vi.fn(), logger);
    const derivedKeyClient = new DerivedKeyClientService(signerConfig, logger);
    const derivedWalletService = new DerivedWalletService(signerConfig, signerSeeds, derivedKeyClient);
    const signer = new TxManagerService({ fundingWallets: [] }, vi.fn(), derivedWalletService, logger);

    return {
      signer,
      tokens: new ProviderTokenService(signer, signerConfig, derivedKeyClient),
      seedHoldingSigner,
      signerSeeds,
      stopKeyService: () => new Promise(resolve => keyService.close(resolve)),
      startKeyService: async () => {
        keyService = await listen(port);
      }
    };
  }

  function listen(port: number) {
    return new Promise<ReturnType<typeof serve>>(resolve => {
      const server = serve({ fetch: keyServiceApp.fetch, port, hostname: "127.0.0.1" }, () => resolve(server));
    });
  }
});
