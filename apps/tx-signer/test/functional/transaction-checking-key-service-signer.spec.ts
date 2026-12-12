import type { JwtTokenPayload } from "@akashnetwork/chain-sdk";
import { Random } from "@cosmjs/crypto";
import { fromBase64, toBase64 } from "@cosmjs/encoding";
import { makeSignDoc } from "@cosmjs/proto-signing";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";
import { container } from "tsyringe";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { envSchema } from "@src/config/env.config";
import type { LoggerService } from "@src/providers/logging.provider";
import { AppConfigService } from "@src/services/app-config/app-config.service";
import { DerivationSeedService } from "@src/services/derivation-seed/derivation-seed.service";
import { DerivedKeyClientService } from "@src/services/derived-key-client/derived-key-client.service";
import { DerivedWalletService } from "@src/services/derived-wallet/derived-wallet.service";
import { ProviderTokenService } from "@src/services/provider-token/provider-token.service";
import { TxManagerService } from "@src/services/tx-manager/tx-manager.service";

const DERIVATION_INDEX = 3;
const CHAIN_ID = "akashnet-2";
const SEED_SETTINGS = ["DERIVATION_WALLET_MNEMONIC_V1", "DERIVATION_WALLET_MNEMONIC_V2", "DERIVATION_WALLET_SEEDS_ENCRYPTED", "DERIVATION_SEED_KMS_KEY"];
const KEY_SERVICE_API_KEY = "transaction-checking-key-service-api-key";
const REFUSAL = "The transaction is not one this signer signs (rule chain-id)";

describe("a signer pointed at a key service that checks transactions", () => {
  it.each(["v2", "v3"])(
    "signs a transaction under seed %s exactly as the seed-holding signer signs it, handing over the whole transaction",
    async seedVersion => {
      const { signer, seedHoldingSigner, received } = await setup();
      const address = await seedHoldingSigner.getDerivedWalletAddress(DERIVATION_INDEX, seedVersion);
      const doc = makeSignDoc(Random.getBytes(48), Random.getBytes(24), CHAIN_ID, 7);

      const response = await signer.getDerivedWallet(DERIVATION_INDEX, seedVersion).signDirect(address, doc);

      expect(response).toEqual(await seedHoldingSigner.getDerivedWallet(DERIVATION_INDEX, seedVersion).signDirect(address, doc));
      expect(received.transactions).toEqual([
        {
          derivationIndex: DERIVATION_INDEX,
          seedVersion,
          chainId: CHAIN_ID,
          accountNumber: "7",
          bodyBytes: toBase64(doc.bodyBytes),
          authInfoBytes: toBase64(doc.authInfoBytes)
        }
      ]);
    }
  );

  it("issues the provider token the key service wrote for the access and lifetime asked for", async () => {
    const { tokens, seedHoldingSigner, received } = await setup();
    const leases: JwtTokenPayload["leases"] = { access: "scoped", scope: ["status", "logs"] };

    const token = await tokens.issue({ derivationIndex: DERIVATION_INDEX, leases, ttl: 120 });

    expect(received.tokenRequests).toEqual([{ derivationIndex: DERIVATION_INDEX, seedVersion: "v2", leases, ttl: 120 }]);
    expect(received.tokensIssued).toEqual([token]);
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()) as JwtTokenPayload;
    expect(payload).toMatchObject({ iss: await seedHoldingSigner.getDerivedWalletAddress(DERIVATION_INDEX), leases });
    expect(payload.exp - payload.iat).toBe(120);
  });

  it("asks the key service to sign no digest, for a transaction or for a provider token", async () => {
    const { signer, tokens, received } = await setup();
    const address = await signer.getDerivedWalletAddress(DERIVATION_INDEX);

    await signer.getDerivedWallet(DERIVATION_INDEX).signDirect(address, makeSignDoc(Random.getBytes(48), Random.getBytes(24), CHAIN_ID, 7));
    await tokens.issue({ derivationIndex: DERIVATION_INDEX, leases: { access: "full" }, ttl: 120 });

    expect(received.digestRequests).toBe(0);
  });

  it("passes on why the key service does not sign a transaction", async () => {
    const { signer } = await setup();
    const address = await signer.getDerivedWalletAddress(DERIVATION_INDEX);
    const doc = makeSignDoc(Random.getBytes(48), Random.getBytes(24), "another-chain", 7);

    await expect(signer.getDerivedWallet(DERIVATION_INDEX).signDirect(address, doc)).rejects.toMatchObject({ status: 403, message: REFUSAL });
  });

  it("answers 502 when the key service does not accept its api key", async () => {
    const { tokens } = await setup({ apiKey: "not-the-api-key-of-the-key-service-0000" });

    await expect(tokens.issue({ derivationIndex: DERIVATION_INDEX, leases: { access: "full" }, ttl: 120 })).rejects.toMatchObject({
      status: 502,
      message: "The key service that signs for user wallets answered 401"
    });
  });

  async function setup(input: { apiKey?: string } = {}) {
    const seedHoldingSigner = container.resolve(TxManagerService);
    const { keyService, received } = createTransactionCheckingKeyService(seedHoldingSigner, container.resolve(ProviderTokenService));
    const server = await new Promise<ReturnType<typeof serve>>(resolve => {
      const listening = serve({ fetch: keyService.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(listening));
    });
    onTestFinished(() => void server.close());

    const signerEnv = Object.fromEntries(Object.entries(process.env).filter(([setting]) => !SEED_SETTINGS.includes(setting)));
    const signerConfig = new AppConfigService(
      envSchema.parse({
        ...signerEnv,
        DERIVED_KEY_SERVICE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        DERIVED_KEY_SERVICE_API_KEY: input.apiKey ?? KEY_SERVICE_API_KEY,
        DERIVED_KEY_SERVICE_CHECKS_TRANSACTIONS: "true"
      })
    );
    const logger = mock<LoggerService>();
    const derivedKeyClient = new DerivedKeyClientService(signerConfig, logger);
    const derivedWalletService = new DerivedWalletService(signerConfig, new DerivationSeedService(signerConfig, vi.fn(), logger), derivedKeyClient);
    const signer = new TxManagerService({ fundingWallets: [] }, vi.fn(), derivedWalletService, logger);

    return { signer, tokens: new ProviderTokenService(signer, signerConfig, derivedKeyClient), seedHoldingSigner, received };
  }

  function createTransactionCheckingKeyService(seedHoldingSigner: TxManagerService, seedHoldingTokens: ProviderTokenService) {
    const received = { transactions: [] as unknown[], tokenRequests: [] as unknown[], tokensIssued: [] as string[], digestRequests: 0 };
    const keyService = new Hono();

    keyService.use("/v1/*", async (c, next) => {
      if (c.req.header("x-api-key") !== KEY_SERVICE_API_KEY) return c.json({ message: "Invalid or missing API key" }, 401);

      await next();
    });
    keyService.post("/v1/keys/derived/public-key", async c => {
      const { data } = await c.req.json();
      const [{ pubkey }] = await seedHoldingSigner.getDerivedWallet(data.derivationIndex, data.seedVersion).getAccounts();

      return c.json({ data: { publicKey: toBase64(pubkey) } });
    });
    keyService.post("/v1/keys/derived/signature", c => {
      received.digestRequests++;

      return c.json({ message: "Not Found" }, 404);
    });
    keyService.post("/v1/tx/derived/sign", async c => {
      const { data } = await c.req.json();
      received.transactions.push(data);

      if (data.chainId !== CHAIN_ID) return c.json({ message: REFUSAL }, 403);

      const wallet = seedHoldingSigner.getDerivedWallet(data.derivationIndex, data.seedVersion);
      const doc = makeSignDoc(fromBase64(data.bodyBytes), fromBase64(data.authInfoBytes), data.chainId, Number(data.accountNumber));
      const { signature } = await wallet.signDirect(await wallet.getFirstAddress(), doc);

      return c.json({ data: { signature: signature.signature } });
    });
    keyService.post("/v1/provider-tokens", async c => {
      const { data } = await c.req.json();
      received.tokenRequests.push(data);
      const token = await seedHoldingTokens.issue(data);
      received.tokensIssued.push(token);

      return c.json({ data: { token } });
    });

    return { keyService, received };
  }
});
