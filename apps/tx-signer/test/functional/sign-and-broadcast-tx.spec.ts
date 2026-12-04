import { MsgAccountDeposit, MsgCreateCertificate, Source } from "@akashnetwork/chain-sdk/private-types/akash.v1";
import { MsgCreateDeployment } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import {
  AuthInfo,
  BaseAccount,
  BasicAllowance,
  type Coin,
  MsgGrantAllowance,
  MsgRevoke,
  MsgSend,
  QueryAccountResponse,
  SimulateResponse,
  TxBody,
  TxRaw
} from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { rawSecp256k1PubkeyToRawAddress } from "@cosmjs/amino";
import { Secp256k1, Secp256k1Signature, sha256 } from "@cosmjs/crypto";
import { fromBase64, fromHex, toBase64, toBech32, toHex } from "@cosmjs/encoding";
import type { Registry } from "@cosmjs/proto-signing";
import { makeSignBytes, makeSignDoc } from "@cosmjs/proto-signing";
import { PubKey } from "cosmjs-types/cosmos/crypto/secp256k1/keys";
import { SimulateRequest } from "cosmjs-types/cosmos/tx/v1beta1/service";
import nock from "nock";
import { container } from "tsyringe";
import { afterAll, afterEach, describe, expect, it, onTestFinished } from "vitest";

import { TxController } from "@src/controllers/tx/tx.controller";
import { app } from "@src/index";
import { fundingOutflowLimits, fundingOutflows, signedTransactions } from "@src/model-schemas";
import { FundingControlsDatabase } from "@src/providers/funding-controls-database.provider";
import { TYPE_REGISTRY } from "@src/providers/type-registry.provider";
import { FundingFreezeRepository } from "@src/repositories/funding-freeze/funding-freeze.repository";
import { FundingOutflowRepository } from "@src/repositories/funding-outflow/funding-outflow.repository";
import { AppConfigService } from "@src/services/app-config/app-config.service";
import { TxManagerService } from "@src/services/tx-manager/tx-manager.service";

import { createAkashAddress } from "@test/seeders";

const DERIVATION_INDEX = 1;
const CHAIN_ID = "sandbox-01";
const ACCOUNT_NUMBER = 42;

interface JsonRpcRequest {
  id: number | string;
  method: string;
  params?: { path?: string; tx?: string; data?: string };
}

describe(TxController.name, () => {
  afterEach(() => {
    nock.cleanAll();
  });

  afterAll(() => {
    nock.enableNetConnect();
  });

  it("signs and broadcasts an unordered transaction through the derived wallet against a mocked RPC node", async () => {
    const { txHash, getBroadcastedTxs } = mockRpcNode();

    const res = await app.request("/v1/tx/derived", {
      method: "POST",
      body: JSON.stringify({ data: { derivationIndex: DERIVATION_INDEX, messages: await buildDerivedMessages() } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { code: 0, hash: txHash, rawLog: "" } });

    const body = TxBody.decode(TxRaw.decode(fromBase64(getBroadcastedTxs()[0])).bodyBytes);
    expect(body.unordered).toBe(true);
    expect(body.timeoutTimestamp).toBeInstanceOf(Date);
  });

  it("signs a derived tx with the wallet of the seed version it names, a seed that reached the signer encrypted", async () => {
    const { txHash, getBroadcastedTxs } = mockRpcNode({ chainId: CHAIN_ID, accountNumber: ACCOUNT_NUMBER });
    const txManagerService = container.resolve(TxManagerService);
    const addedSeedAddress = await txManagerService.getDerivedWalletAddress(DERIVATION_INDEX, "v3");

    const res = await app.request("/v1/tx/derived", {
      method: "POST",
      body: JSON.stringify({ data: { derivationIndex: DERIVATION_INDEX, seedVersion: "v3", messages: await buildDerivedMessages(addedSeedAddress) } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { code: 0, hash: txHash, rawLog: "" } });
    expect(addedSeedAddress).not.toBe(await txManagerService.getDerivedWalletAddress(DERIVATION_INDEX));
    await expect(readSignerOf(getBroadcastedTxs()[0])).resolves.toEqual({ address: addedSeedAddress, hasValidSignature: true });
  });

  it("rejects a derived tx on behalf of the current wallet of an index when it names another seed version", async () => {
    const res = await app.request("/v1/tx/derived", {
      method: "POST",
      body: JSON.stringify({ data: { derivationIndex: DERIVATION_INDEX, seedVersion: "v3", messages: await buildDerivedMessages() } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(403);
  });

  it("signs nothing in the name of a first-generation wallet, whose seed only answers addresses", async () => {
    const firstGenerationAddress = await container.resolve(TxManagerService).getDerivedWalletAddress(DERIVATION_INDEX, "v1");

    const res = await app.request("/v1/tx/derived", {
      method: "POST",
      body: JSON.stringify({ data: { derivationIndex: DERIVATION_INDEX, seedVersion: "v1", messages: await buildDerivedMessages(firstGenerationAddress) } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ message: "Derivation seed v1 only answers addresses, so nothing is signed with it" });
  });

  it("signs and broadcasts an unordered transaction through the funding wallet against a mocked RPC node", async () => {
    const { txHash, getBroadcastedTxs } = mockRpcNode({ chainId: CHAIN_ID, accountNumber: ACCOUNT_NUMBER });
    const [seedPhraseFundingWalletAddress] = await container.resolve(TxManagerService).getFundingWalletAddresses();

    const res = await app.request("/v1/tx/funding", {
      method: "POST",
      body: JSON.stringify({ data: { messages: await buildFundingMessages(), granteeDerivationIndex: DERIVATION_INDEX } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { code: 0, hash: txHash, rawLog: "" } });
    await expect(readSignerOf(getBroadcastedTxs()[0])).resolves.toEqual({ address: seedPhraseFundingWalletAddress, hasValidSignature: true });
  });

  it("signs a funding tx with the funding wallet whose key the key service holds, when the grant names that wallet", async () => {
    const { txHash, getBroadcastedTxs } = mockRpcNode({ chainId: CHAIN_ID, accountNumber: ACCOUNT_NUMBER });
    const [seedPhraseFundingWalletAddress, keyServiceFundingWalletAddress] = await container.resolve(TxManagerService).getFundingWalletAddresses();

    const res = await app.request("/v1/tx/funding", {
      method: "POST",
      body: JSON.stringify({
        data: { messages: await buildFundingMessages({ granter: keyServiceFundingWalletAddress }), granteeDerivationIndex: DERIVATION_INDEX }
      }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { code: 0, hash: txHash, rawLog: "" } });
    expect(keyServiceFundingWalletAddress).not.toBe(seedPhraseFundingWalletAddress);
    await expect(readSignerOf(getBroadcastedTxs()[0])).resolves.toEqual({ address: keyServiceFundingWalletAddress, hasValidSignature: true });
  });

  it("accepts the funding wallet whose key the key service holds as fee granter of a derived tx", async () => {
    const { txHash } = mockRpcNode();
    const [, keyServiceFundingWalletAddress] = await container.resolve(TxManagerService).getFundingWalletAddresses();

    const res = await app.request("/v1/tx/derived", {
      method: "POST",
      body: JSON.stringify({
        data: {
          derivationIndex: DERIVATION_INDEX,
          messages: await buildDerivedMessages(),
          options: { fee: { granter: keyServiceFundingWalletAddress } }
        }
      }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { code: 0, hash: txHash, rawLog: "" } });
  });

  it("signs a funding tx revoking a deposit grant the funding wallet issued", async () => {
    const { txHash } = mockRpcNode();

    const res = await app.request("/v1/tx/funding", {
      method: "POST",
      body: JSON.stringify({ data: { messages: await buildRevokeDepositGrantMessages() } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { code: 0, hash: txHash, rawLog: "" } });
  });

  it("signs a funding tx that sends one funding wallet's coins to the other, with the wallet the coins leave", async () => {
    const { txHash, getBroadcastedTxs } = mockRpcNode({ chainId: CHAIN_ID, accountNumber: ACCOUNT_NUMBER });
    const [seedPhraseFundingWalletAddress, keyServiceFundingWalletAddress] = await container.resolve(TxManagerService).getFundingWalletAddresses();

    const res = await app.request("/v1/tx/funding", {
      method: "POST",
      body: JSON.stringify({ data: { messages: buildSendMessages({ from: seedPhraseFundingWalletAddress, to: keyServiceFundingWalletAddress }) } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { code: 0, hash: txHash, rawLog: "" } });
    await expect(readSignerOf(getBroadcastedTxs()[0])).resolves.toEqual({ address: seedPhraseFundingWalletAddress, hasValidSignature: true });
  });

  it("rejects a funding tx that sends a funding wallet's coins to an address that is no funding wallet", async () => {
    const [seedPhraseFundingWalletAddress] = await container.resolve(TxManagerService).getFundingWalletAddresses();

    const res = await app.request("/v1/tx/funding", {
      method: "POST",
      body: JSON.stringify({ data: { messages: buildSendMessages({ from: seedPhraseFundingWalletAddress, to: createAkashAddress() }) } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(403);
  });

  it("rejects a funding tx that sends the coins of an address that is no funding wallet", async () => {
    const [seedPhraseFundingWalletAddress] = await container.resolve(TxManagerService).getFundingWalletAddresses();

    const res = await app.request("/v1/tx/funding", {
      method: "POST",
      body: JSON.stringify({ data: { messages: buildSendMessages({ from: createAkashAddress(), to: seedPhraseFundingWalletAddress }) } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(403);
  });

  it("rejects a funding tx revoking a deposit grant another granter issued", async () => {
    const res = await app.request("/v1/tx/funding", {
      method: "POST",
      body: JSON.stringify({ data: { messages: await buildRevokeDepositGrantMessages(createAkashAddress()) } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(403);
  });

  it("retries a gas simulation that failed at the transport with a transaction window opened for the retry", async () => {
    const { txHash, getSimulatedTimeoutTimestamps } = mockRpcNode({ failSimulateTimes: 1 });

    const res = await app.request("/v1/tx/derived", {
      method: "POST",
      body: JSON.stringify({ data: { derivationIndex: DERIVATION_INDEX, messages: await buildDerivedMessages() } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { code: 0, hash: txHash, rawLog: "" } });

    const [firstAttempt, secondAttempt] = getSimulatedTimeoutTimestamps();
    expect(getSimulatedTimeoutTimestamps()).toHaveLength(2);
    expect(secondAttempt).toBeGreaterThan(firstAttempt);
  });

  it("reports the transport failure and stops after four gas simulation attempts when every one fails", async () => {
    const { getSimulatedTimeoutTimestamps } = mockRpcNode({ failSimulateTimes: 10 });

    const res = await app.request("/v1/tx/derived", {
      method: "POST",
      body: JSON.stringify({ data: { derivationIndex: DERIVATION_INDEX, messages: await buildDerivedMessages() } }),
      headers: authorizedHeaders()
    });

    const body = await res.text();

    expect(getSimulatedTimeoutTimestamps()).toHaveLength(4);
    expect(res.status).toBe(503);
    expect(body).toMatch(/Bad status on response: 503/);
    expect(body).not.toMatch(/tx timeout/);
  });

  it("answers 400 with the chain's own message and broadcasts nothing when the chain fails to execute a message in simulation", async () => {
    const log =
      "rpc error: code = Unknown desc = failed to execute message; message index: 0: account not found [cosmos/cosmos-sdk@v0.53.6/baseapp/baseapp.go:1052] with gas used: '34881': unknown request";
    const { getBroadcastedTxs } = mockRpcNode({ simulateRejection: { code: 6, log } });

    const res = await app.request("/v1/tx/derived", {
      method: "POST",
      body: JSON.stringify({ data: { derivationIndex: DERIVATION_INDEX, messages: await buildDerivedMessages() } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "BadRequestError", message: `Query failed with (6): ${log}`, code: "bad_request", type: "client_error" });
    expect(getBroadcastedTxs()).toHaveLength(0);
  });

  it("answers 400 with the chain's own message and broadcasts nothing when the chain refuses a message as invalid in simulation", async () => {
    const log = "rpc error: code = Unknown desc = invalid deposit with gas used: '1150': unknown request";
    const { getBroadcastedTxs } = mockRpcNode({ simulateRejection: { code: 6, log } });

    const res = await app.request("/v1/tx/derived", {
      method: "POST",
      body: JSON.stringify({ data: { derivationIndex: DERIVATION_INDEX, messages: await buildDerivedMessages() } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "BadRequestError", message: `Query failed with (6): ${log}`, code: "bad_request", type: "client_error" });
    expect(getBroadcastedTxs()).toHaveLength(0);
  });

  it("records a derived tx it signed under the hash the chain knows it by, so it is not reported as unrecorded", async () => {
    const { getBroadcastedTxs } = mockRpcNode();
    const derivedWalletAddress = await container.resolve(TxManagerService).getDerivedWalletAddress(DERIVATION_INDEX);
    await app.request("/v1/tx/derived", {
      method: "POST",
      body: JSON.stringify({ data: { derivationIndex: DERIVATION_INDEX, messages: await buildDerivedMessages() } }),
      headers: authorizedHeaders()
    });
    const signedTxHash = toHex(sha256(fromBase64(getBroadcastedTxs()[0]))).toUpperCase();
    const foreignTxHash = "AB".repeat(32);

    const res = await app.request("/v1/tx/unrecorded", {
      method: "POST",
      body: JSON.stringify({ data: { hashes: [signedTxHash.toLowerCase(), foreignTxHash] } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { hashes: [foreignTxHash] } });
    const recorded = await container.resolve(FundingControlsDatabase).orm.select().from(signedTransactions);
    expect(recorded).toContainEqual({ txHash: signedTxHash, signerAddress: derivedWalletAddress, signedAt: expect.any(Date) });
  });

  it("records a funding tx it signed with the funding wallet that signed it", async () => {
    const { getBroadcastedTxs } = mockRpcNode({ chainId: CHAIN_ID, accountNumber: ACCOUNT_NUMBER });
    const [seedPhraseFundingWalletAddress] = await container.resolve(TxManagerService).getFundingWalletAddresses();

    await app.request("/v1/tx/funding", {
      method: "POST",
      body: JSON.stringify({ data: { messages: await buildFundingMessages(), granteeDerivationIndex: DERIVATION_INDEX } }),
      headers: authorizedHeaders()
    });

    const signedTxHash = toHex(sha256(fromBase64(getBroadcastedTxs()[0]))).toUpperCase();
    const recorded = await container.resolve(FundingControlsDatabase).orm.select().from(signedTransactions);
    expect(recorded).toContainEqual({ txHash: signedTxHash, signerAddress: seedPhraseFundingWalletAddress, signedAt: expect.any(Date) });
  });

  it.each([
    ["no hash at all", []],
    ["a hash that is not 64 hex characters", ["abc123"]],
    ["more hashes than one request may carry", Array.from({ length: 501 }, () => "CD".repeat(32))]
  ])("refuses a question about unrecorded transactions that carries %s", async (_, hashes) => {
    const res = await app.request("/v1/tx/unrecorded", { method: "POST", body: JSON.stringify({ data: { hashes } }), headers: authorizedHeaders() });

    expect(res.status).toBe(400);
  });

  it("answers the largest question one request may carry", async () => {
    const hashes = Array.from({ length: 500 }, (_, index) => index.toString(16).toUpperCase().padStart(64, "0"));

    const res = await app.request("/v1/tx/unrecorded", { method: "POST", body: JSON.stringify({ data: { hashes } }), headers: authorizedHeaders() });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { hashes } });
  });

  it("rejects a question about unrecorded transactions that carries no API key", async () => {
    const res = await app.request("/v1/tx/unrecorded", {
      method: "POST",
      body: JSON.stringify({ data: { hashes: ["AB".repeat(32)] } }),
      headers: new Headers({ "Content-Type": "application/json" })
    });

    expect(res.status).toBe(401);
  });

  it("rejects a tx request that carries no API key", async () => {
    const res = await app.request("/v1/tx/derived", {
      method: "POST",
      body: JSON.stringify({ data: { derivationIndex: DERIVATION_INDEX, messages: await buildDerivedMessages() } }),
      headers: new Headers({ "Content-Type": "application/json" })
    });

    expect(res.status).toBe(401);
  });

  it("rejects a tx request that carries the wrong API key", async () => {
    const res = await app.request("/v1/tx/funding", {
      method: "POST",
      body: JSON.stringify({ data: { messages: await buildFundingMessages() } }),
      headers: new Headers({ "Content-Type": "application/json", "x-api-key": "not-the-configured-api-key-0000000000000" })
    });

    expect(res.status).toBe(401);
  });

  it("serves healthz without an API key", async () => {
    const res = await app.request("/v1/healthz/readiness");

    expect(res.status).toBe(200);
  });

  it("rejects a derived tx acting on behalf of an account other than the requested wallet", async () => {
    const res = await app.request("/v1/tx/derived", {
      method: "POST",
      body: JSON.stringify({ data: { derivationIndex: DERIVATION_INDEX, messages: await buildDerivedMessages(createAkashAddress()) } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(403);
  });

  it("rejects a derived tx that names a fee granter other than the funding wallet", async () => {
    const res = await app.request("/v1/tx/derived", {
      method: "POST",
      body: JSON.stringify({
        data: {
          derivationIndex: DERIVATION_INDEX,
          messages: await buildDerivedMessages(),
          options: { fee: { granter: createAkashAddress() } }
        }
      }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(403);
  });

  it("rejects a funding tx granting to an address other than the managed wallet it names", async () => {
    const res = await app.request("/v1/tx/funding", {
      method: "POST",
      body: JSON.stringify({ data: { messages: await buildFundingMessages({ grantee: createAkashAddress() }), granteeDerivationIndex: DERIVATION_INDEX } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(403);
  });

  it("rejects a funding tx granting without naming the managed wallet it grants to", async () => {
    const res = await app.request("/v1/tx/funding", {
      method: "POST",
      body: JSON.stringify({ data: { messages: await buildFundingMessages() } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(403);
  });

  it("rejects a funding tx whose grant declares no spend limit", async () => {
    const res = await app.request("/v1/tx/funding", {
      method: "POST",
      body: JSON.stringify({ data: { messages: await buildFundingMessages({ spendLimit: [] }), granteeDerivationIndex: DERIVATION_INDEX } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(403);
  });

  it("rejects a funding tx granting a denom that is not grantable", async () => {
    const res = await app.request("/v1/tx/funding", {
      method: "POST",
      body: JSON.stringify({
        data: { messages: await buildFundingMessages({ spendLimit: [{ denom: "ibc/SOMETHING", amount: "1" }] }), granteeDerivationIndex: DERIVATION_INDEX }
      }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(403);
  });

  it("rejects a derived tx carrying a message type the derived wallet is not allowed to sign", async () => {
    const res = await app.request("/v1/tx/derived", {
      method: "POST",
      body: JSON.stringify({ data: { derivationIndex: DERIVATION_INDEX, messages: await buildFundingMessages() } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "validation_error" });
  });

  it("rejects a funding tx carrying a message type the funding wallet is not allowed to sign", async () => {
    const res = await app.request("/v1/tx/funding", {
      method: "POST",
      body: JSON.stringify({ data: { messages: await buildDerivedMessages() } }),
      headers: authorizedHeaders()
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "validation_error" });
  });

  describe("when funding is frozen", () => {
    it("refuses a funding tx with 503 and broadcasts nothing, then signs it once the freeze is lifted", async () => {
      const { txHash, getBroadcastedTxs } = mockRpcNode({ chainId: CHAIN_ID, accountNumber: ACCOUNT_NUMBER });
      const { liftFreeze } = await freezeFunding();
      const request = {
        method: "POST",
        body: JSON.stringify({ data: { messages: await buildFundingMessages(), granteeDerivationIndex: DERIVATION_INDEX } }),
        headers: authorizedHeaders()
      };

      const refused = await app.request("/v1/tx/funding", request);

      expect(refused.status).toBe(503);
      expect(await refused.json()).toMatchObject({
        message: "Funding is frozen, so no grant, transfer or deposit from a funding wallet is signed",
        data: { fundingRefusal: "frozen" }
      });
      expect(getBroadcastedTxs()).toEqual([]);

      await liftFreeze();
      const signed = await app.request("/v1/tx/funding", request);

      expect(signed.status).toBe(200);
      expect(await signed.json()).toEqual({ data: { code: 0, hash: txHash, rawLog: "" } });
    });

    it("refuses a user wallet's deposit drawn from a grant with 503 and broadcasts nothing", async () => {
      const { getBroadcastedTxs } = mockRpcNode();
      await freezeFunding();

      const res = await app.request("/v1/tx/derived", {
        method: "POST",
        body: JSON.stringify({ data: { derivationIndex: DERIVATION_INDEX, messages: await buildDeploymentDepositMessages() } }),
        headers: authorizedHeaders()
      });

      expect(res.status).toBe(503);
      expect(getBroadcastedTxs()).toEqual([]);
    });

    it("keeps signing what a user wallet does without a funding wallet's coins", async () => {
      const { txHash } = mockRpcNode();
      await freezeFunding();

      const res = await app.request("/v1/tx/derived", {
        method: "POST",
        body: JSON.stringify({ data: { derivationIndex: DERIVATION_INDEX, messages: await buildDerivedMessages() } }),
        headers: authorizedHeaders()
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: { code: 0, hash: txHash, rawLog: "" } });
    });

    async function freezeFunding() {
      const repository = container.resolve(FundingFreezeRepository);
      const liftFreeze = () => repository.liftActive({ liftedBy: "functional test" });
      await repository.create({ reason: "functional test", frozenBy: "functional test" });
      onTestFinished(async () => {
        await liftFreeze();
      });

      return { liftFreeze };
    }
  });

  describe("when a limit bounds what leaves the funding wallets", () => {
    it("signs a deposit within an enforced limit and records it as landed", async () => {
      const { txHash } = mockRpcNode();
      const { readOutflows } = await limitOutflow({ maxAmount: 5_000_000n, isEnforced: true });

      const res = await requestDeploymentDeposit();

      expect(res.status).toBe(200);
      await expect(readOutflows()).resolves.toEqual([{ denom: "uact", amount: 5_000_000n, status: "landed", txHash }]);
    });

    it("refuses a deposit past an enforced limit with 429, broadcasts nothing and stops counting it", async () => {
      const { getBroadcastedTxs } = mockRpcNode();
      const { readOutflows } = await limitOutflow({ maxAmount: 4_999_999n, isEnforced: true });

      const res = await requestDeploymentDeposit();

      expect(res.status).toBe(429);
      expect(await res.json()).toMatchObject({
        message: "This deposit would take more out of the funding wallets than may leave them in 24 hours",
        data: { fundingRefusal: "limit_reached" }
      });
      expect(getBroadcastedTxs()).toEqual([]);
      await expect(readOutflows()).resolves.toEqual([{ denom: "uact", amount: 5_000_000n, status: "released", txHash: null }]);
    });

    it("refuses the second of two deposits that only together pass an enforced limit", async () => {
      mockRpcNode();
      await limitOutflow({ maxAmount: 9_999_999n, isEnforced: true });

      const first = await requestDeploymentDeposit();
      mockRpcNode();
      const second = await requestDeploymentDeposit();

      expect(first.status).toBe(200);
      expect(second.status).toBe(429);
    });

    it("signs a deposit past a limit that is only reported", async () => {
      mockRpcNode();
      const { readOutflows } = await limitOutflow({ maxAmount: 1n, isEnforced: false });

      const res = await requestDeploymentDeposit();

      expect(res.status).toBe(200);
      await expect(readOutflows()).resolves.toMatchObject([{ status: "landed" }]);
    });

    async function requestDeploymentDeposit() {
      return await app.request("/v1/tx/derived", {
        method: "POST",
        body: JSON.stringify({ data: { derivationIndex: DERIVATION_INDEX, messages: await buildDeploymentDepositMessages() } }),
        headers: authorizedHeaders()
      });
    }

    async function limitOutflow(input: { maxAmount: bigint; isEnforced: boolean }) {
      const { orm } = container.resolve(FundingControlsDatabase);
      await orm.delete(fundingOutflows);
      await container.resolve(FundingOutflowRepository).setLimit({ denom: "uact", scope: "total", setBy: "functional test", ...input });
      onTestFinished(async () => {
        await orm.delete(fundingOutflowLimits);
      });

      return {
        readOutflows: async () =>
          await orm
            .select({ denom: fundingOutflows.denom, amount: fundingOutflows.amount, status: fundingOutflows.status, txHash: fundingOutflows.txHash })
            .from(fundingOutflows)
      };
    }
  });

  async function buildDeploymentDepositMessages() {
    return encodeMessages({
      typeUrl: `/${MsgCreateDeployment.$type}`,
      value: MsgCreateDeployment.fromPartial({
        id: { owner: await container.resolve(TxManagerService).getDerivedWalletAddress(DERIVATION_INDEX), dseq: "1" },
        deposit: { amount: { denom: "uact", amount: "5000000" }, sources: [Source.grant] }
      })
    });
  }

  function authorizedHeaders() {
    return new Headers({ "Content-Type": "application/json", "x-api-key": container.resolve(AppConfigService).get("ACCESS_API_KEY") });
  }

  async function buildDerivedMessages(owner?: string) {
    return encodeMessages({
      typeUrl: `/${MsgCreateCertificate.$type}`,
      value: MsgCreateCertificate.fromPartial({
        owner: owner ?? (await container.resolve(TxManagerService).getDerivedWalletAddress(DERIVATION_INDEX)),
        cert: Uint8Array.from([1, 2, 3]),
        pubkey: Uint8Array.from([4, 5, 6])
      })
    });
  }

  async function buildFundingMessages(input: { granter?: string; grantee?: string; spendLimit?: Coin[] } = {}) {
    const txManagerService = container.resolve(TxManagerService);
    const spendLimit = input.spendLimit ?? [{ denom: "uakt", amount: "1000" }];

    return encodeMessages({
      typeUrl: `/${MsgGrantAllowance.$type}`,
      value: MsgGrantAllowance.fromPartial({
        granter: input.granter ?? (await txManagerService.getFundingWalletAddresses())[0],
        grantee: input.grantee ?? (await txManagerService.getDerivedWalletAddress(DERIVATION_INDEX)),
        allowance: {
          typeUrl: `/${BasicAllowance.$type}`,
          value: Uint8Array.from(BasicAllowance.encode(BasicAllowance.fromPartial({ spendLimit })).finish())
        }
      })
    });
  }

  async function buildRevokeDepositGrantMessages(granter?: string) {
    const txManagerService = container.resolve(TxManagerService);

    return encodeMessages({
      typeUrl: `/${MsgRevoke.$type}`,
      value: MsgRevoke.fromPartial({
        granter: granter ?? (await txManagerService.getFundingWalletAddresses())[0],
        grantee: await txManagerService.getDerivedWalletAddress(DERIVATION_INDEX),
        msgTypeUrl: `/${MsgAccountDeposit.$type}`
      })
    });
  }

  function buildSendMessages({ from, to }: { from: string; to: string }) {
    return encodeMessages({
      typeUrl: `/${MsgSend.$type}`,
      value: MsgSend.fromPartial({ fromAddress: from, toAddress: to, amount: [{ denom: "uact", amount: "1000000" }] })
    });
  }

  async function readSignerOf(broadcastedTx: string) {
    const txRaw = TxRaw.decode(fromBase64(broadcastedTx));
    const [signerInfo] = AuthInfo.decode(txRaw.authInfoBytes).signerInfos;
    const publicKey = PubKey.decode(signerInfo.publicKey!.value).key;
    const signedDigest = sha256(makeSignBytes(makeSignDoc(txRaw.bodyBytes, txRaw.authInfoBytes, CHAIN_ID, ACCOUNT_NUMBER)));

    return {
      address: toBech32("akash", rawSecp256k1PubkeyToRawAddress(publicKey)),
      hasValidSignature: await Secp256k1.verifySignature(Secp256k1Signature.fromFixedLength(txRaw.signatures[0]), signedDigest, publicKey)
    };
  }

  function encodeMessages(message: { typeUrl: string; value: object }) {
    const registry = container.resolve<Registry>(TYPE_REGISTRY);
    return [{ typeUrl: message.typeUrl, value: toBase64(registry.encode(message)) }];
  }

  function mockRpcNode(
    input: {
      chainId?: string;
      accountNumber?: number;
      sequence?: number;
      gasUsed?: number;
      height?: number;
      txHash?: string;
      failSimulateTimes?: number;
      simulateRejection?: { code: number; log: string };
    } = {}
  ) {
    const chainId = input.chainId ?? "sandbox-01";
    const accountNumber = input.accountNumber ?? 42;
    const sequence = input.sequence ?? 7;
    const gasUsed = input.gasUsed ?? 100_000;
    const height = input.height ?? 1_000;
    const txHash = input.txHash ?? "AB".repeat(32);
    const broadcastedTxs: string[] = [];
    const simulatedTxs: string[] = [];
    let simulateFailuresLeft = input.failSimulateTimes ?? 0;

    const accountValue = toBase64(
      QueryAccountResponse.encode(
        QueryAccountResponse.fromPartial({
          account: {
            typeUrl: "/cosmos.auth.v1beta1.BaseAccount",
            value: BaseAccount.encode(
              BaseAccount.fromPartial({ address: createAkashAddress(), accountNumber: BigInt(accountNumber), sequence: BigInt(sequence) })
            ).finish()
          }
        })
      ).finish()
    );

    const simulateValue = toBase64(
      SimulateResponse.encode(SimulateResponse.fromPartial({ gasInfo: { gasUsed: BigInt(gasUsed), gasWanted: BigInt(gasUsed) } })).finish()
    );

    const isSimulate = (request: JsonRpcRequest) => request.method === "abci_query" && request.params?.path?.includes("Simulate") === true;

    const reply = (request: JsonRpcRequest) => {
      const base = { jsonrpc: "2.0", id: request.id };

      switch (request.method) {
        case "status":
          return {
            ...base,
            result: {
              node_info: {
                protocol_version: { p2p: "8", block: "11", app: "0" },
                id: "AB".repeat(20),
                listen_addr: "tcp://0.0.0.0:26656",
                network: chainId,
                version: "0.38.17",
                channels: "40202122233038606100",
                moniker: "test-node",
                other: { tx_index: "on", rpc_address: "tcp://0.0.0.0:26657" }
              },
              sync_info: {
                latest_block_hash: "AB".repeat(32),
                latest_app_hash: "AB".repeat(32),
                latest_block_height: String(height),
                latest_block_time: "2024-01-01T00:00:00.000Z",
                catching_up: false
              },
              validator_info: {
                address: "AB".repeat(20),
                pub_key: { type: "tendermint/PubKeyEd25519", value: toBase64(new Uint8Array(32)) },
                voting_power: "0"
              }
            }
          };
        case "abci_query": {
          if (isSimulate(request) && input.simulateRejection) {
            return {
              ...base,
              result: { response: { ...input.simulateRejection, info: "", index: "0", value: "", height: String(height), codespace: "sdk" } }
            };
          }

          const value = isSimulate(request) ? simulateValue : accountValue;
          return { ...base, result: { response: { code: 0, log: "", info: "", index: "0", value, height: String(height), codespace: "" } } };
        }
        case "broadcast_tx_sync":
          broadcastedTxs.push(request.params!.tx!);
          return { ...base, result: { code: 0, data: "", log: "", codespace: "", hash: txHash } };
        case "tx_search":
          return {
            ...base,
            result: {
              total_count: "1",
              txs: [
                {
                  hash: txHash,
                  height: String(height),
                  index: 0,
                  tx_result: { code: 0, log: "", gas_wanted: String(gasUsed), gas_used: String(gasUsed), events: [] },
                  tx: toBase64(Uint8Array.from([1, 2, 3]))
                }
              ]
            }
          };
        default:
          throw new Error(`Unexpected RPC method: ${request.method}`);
      }
    };

    nock(process.env.RPC_NODE_ENDPOINT ?? "http://localhost:26657")
      .persist()
      .post(/.*/)
      .reply((_uri, requestBody) => {
        const request = requestBody as JsonRpcRequest;

        if (isSimulate(request)) {
          simulatedTxs.push(request.params!.data!);

          if (simulateFailuresLeft > 0) {
            simulateFailuresLeft -= 1;
            return [503, ""];
          }
        }

        return [200, reply(request)];
      });

    return {
      txHash,
      chainId,
      accountNumber,
      sequence,
      gasUsed,
      height,
      getBroadcastedTxs: () => broadcastedTxs,
      getSimulatedTimeoutTimestamps: () =>
        simulatedTxs.map(data => TxBody.decode(TxRaw.decode(SimulateRequest.decode(fromHex(data)).txBytes).bodyBytes).timeoutTimestamp!.getTime())
    };
  }
});
