import { Random } from "@cosmjs/crypto";
import { makeSignDoc } from "@cosmjs/proto-signing";
import { serve } from "@hono/node-server";
import { readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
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
import { TxManagerService } from "@src/services/tx-manager/tx-manager.service";

import { createThrowawayCertificate, type ThrowawayCertificate } from "@test/services/throwaway-certificate";

const DERIVATION_INDEX = 3;
const SEED_SETTINGS = ["DERIVATION_WALLET_MNEMONIC_V1", "DERIVATION_WALLET_MNEMONIC_V2", "DERIVATION_WALLET_SEEDS_ENCRYPTED", "DERIVATION_SEED_KMS_KEY"];
const UNREACHABLE = { status: 503, message: "The key service that signs for user wallets could not be reached" };

describe("a signer pointed at a key service that admits only clients it knows", () => {
  it("signs for a user wallet with the certificate it is given, exactly as the seed-holding signer signs", async () => {
    const { signerWith, seedHoldingSigner, serverCertificate, clientCertificate } = await setup();
    const signer = signerWith({
      DERIVED_KEY_SERVICE_CA_FILE: serverCertificate.certFile,
      DERIVED_KEY_SERVICE_CLIENT_CERT_FILE: clientCertificate.certFile,
      DERIVED_KEY_SERVICE_CLIENT_KEY_FILE: clientCertificate.keyFile
    });
    const address = await seedHoldingSigner.getDerivedWalletAddress(DERIVATION_INDEX);
    const doc = makeSignDoc(Random.getBytes(48), Random.getBytes(24), "akashnet-2", 7);

    await expect(signer.getDerivedWalletAddress(DERIVATION_INDEX)).resolves.toBe(address);
    await expect(signer.getDerivedWallet(DERIVATION_INDEX).signDirect(address, doc)).resolves.toEqual(
      await seedHoldingSigner.getDerivedWallet(DERIVATION_INDEX).signDirect(address, doc)
    );
  });

  it("answers 503 when it is given no certificate to show", async () => {
    const { signerWith, serverCertificate } = await setup();
    const signer = signerWith({ DERIVED_KEY_SERVICE_CA_FILE: serverCertificate.certFile });

    await expect(signer.getDerivedWalletAddress(DERIVATION_INDEX)).rejects.toMatchObject(UNREACHABLE);
  });

  it("answers 503 when the certificate it shows is not one the key service knows", async () => {
    const { signerWith, serverCertificate } = await setup();
    const stranger = setupCertificate("clientAuth");
    const signer = signerWith({
      DERIVED_KEY_SERVICE_CA_FILE: serverCertificate.certFile,
      DERIVED_KEY_SERVICE_CLIENT_CERT_FILE: stranger.certFile,
      DERIVED_KEY_SERVICE_CLIENT_KEY_FILE: stranger.keyFile
    });

    await expect(signer.getDerivedWalletAddress(DERIVATION_INDEX)).rejects.toMatchObject(UNREACHABLE);
  });

  it("answers 503 rather than talk to a key service its authorities do not vouch for", async () => {
    const { signerWith, clientCertificate } = await setup();
    const anotherServer = setupCertificate("serverAuth");
    const signer = signerWith({
      DERIVED_KEY_SERVICE_CA_FILE: anotherServer.certFile,
      DERIVED_KEY_SERVICE_CLIENT_CERT_FILE: clientCertificate.certFile,
      DERIVED_KEY_SERVICE_CLIENT_KEY_FILE: clientCertificate.keyFile
    });

    await expect(signer.getDerivedWalletAddress(DERIVATION_INDEX)).rejects.toMatchObject(UNREACHABLE);
  });

  function setupCertificate(usage: "serverAuth" | "clientAuth"): ThrowawayCertificate {
    const certificate = createThrowawayCertificate(usage);
    onTestFinished(() => rmSync(certificate.directory, { recursive: true }));

    return certificate;
  }

  async function setup() {
    const serverCertificate = setupCertificate("serverAuth");
    const clientCertificate = setupCertificate("clientAuth");
    const keyService = await new Promise<ReturnType<typeof serve>>(resolve => {
      const listening = serve(
        {
          fetch: keyServiceApp.fetch,
          port: 0,
          hostname: "127.0.0.1",
          createServer,
          serverOptions: {
            cert: readFileSync(serverCertificate.certFile),
            key: readFileSync(serverCertificate.keyFile),
            ca: [readFileSync(clientCertificate.certFile)],
            requestCert: true,
            rejectUnauthorized: true
          }
        },
        () => resolve(listening)
      );
    });
    onTestFinished(() => void keyService.close());
    const { port } = keyService.address() as AddressInfo;
    const signerEnv = Object.fromEntries(Object.entries(process.env).filter(([setting]) => !SEED_SETTINGS.includes(setting)));
    const logger = mock<LoggerService>();

    return {
      seedHoldingSigner: container.resolve(TxManagerService),
      serverCertificate,
      clientCertificate,
      signerWith: (tlsFiles: Record<string, string>) => {
        const config = new AppConfigService(
          envSchema.parse({
            ...signerEnv,
            DERIVED_KEY_SERVICE_URL: `https://127.0.0.1:${port}`,
            DERIVED_KEY_SERVICE_API_KEY: container.resolve(AppConfigService).get("ACCESS_API_KEY"),
            ...tlsFiles
          })
        );
        const derivedWalletService = new DerivedWalletService(
          config,
          new DerivationSeedService(config, vi.fn(), logger),
          new DerivedKeyClientService(config, logger)
        );

        return new TxManagerService({ fundingWallets: [] }, vi.fn(), derivedWalletService, logger);
      }
    };
  }
});
