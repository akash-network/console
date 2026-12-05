import { AuthInfo, SimulateResponse, TxBody, TxRaw } from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { toBase64 } from "@cosmjs/encoding";
import type { EncodeObject, Registry } from "@cosmjs/proto-signing";
import type { Account } from "@cosmjs/stargate";
import type { Comet38Client, RpcClient } from "@cosmjs/tendermint-rpc";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";
import { SimulateRequest } from "cosmjs-types/cosmos/tx/v1beta1/service";

import { createAkashAddress } from "../../../test/seeders";
import type { Wallet } from "../wallet/wallet";
import { MessageExecutionFailedError } from "./message-execution-failed.error";
import type { UnorderedTxSignConfig } from "./signing-stargate-client.factory";
import { createSigningStargateClientFactory, SigningStargateWithUnorderedSupportClient, simulateBudgetMs } from "./signing-stargate-client.factory";
import { SimulationExpiredError } from "./simulation-expired.error";

const SIGN_CONFIG: UnorderedTxSignConfig = { ttlMs: 180_000, gasMultiplier: 1.2, averageGasPrice: 0.025 };
const RPC_REQUEST_TIMEOUT_MS = 10_000;

describe(createSigningStargateClientFactory.name, () => {
  it("builds an RpcClient via the injected factory and passes it to Comet38Client", () => {
    const endpoint = faker.internet.url();
    const signer = mock<Wallet>();
    const mockClient = mock<SigningStargateWithUnorderedSupportClient>({});
    const mockCometClient = mock<Comet38Client>();
    const mockRpcClient = mock<RpcClient>();

    const createRpcClient = vi.fn().mockReturnValue(mockRpcClient);
    const mockFactory = vi.fn().mockReturnValue(mockClient);
    const MockComet38Client = {
      create: vi.fn().mockReturnValue(mockCometClient)
    } as unknown as typeof Comet38Client;

    const factory = createSigningStargateClientFactory(createRpcClient, MockComet38Client, mockFactory);
    const result = factory(endpoint, signer, { signConfig: SIGN_CONFIG, rpcRequestTimeoutMs: RPC_REQUEST_TIMEOUT_MS });

    expect(createRpcClient).toHaveBeenCalledWith(endpoint, RPC_REQUEST_TIMEOUT_MS);
    expect(MockComet38Client.create).toHaveBeenCalledWith(mockRpcClient);
    expect(mockFactory).toHaveBeenCalledWith(mockCometClient, signer, { signConfig: SIGN_CONFIG });
    expect(result).toBe(mockClient);
  });

  it("forwards the registry and sign config to the client factory", () => {
    const endpoint = faker.internet.url();
    const signer = mock<Wallet>();
    const mockClient = mock<SigningStargateWithUnorderedSupportClient>({});
    const mockCometClient = mock<Comet38Client>();
    const mockRpcClient = mock<RpcClient>();
    const registry = mock<Registry>();

    const createRpcClient = vi.fn().mockReturnValue(mockRpcClient);
    const mockFactory = vi.fn().mockReturnValue(mockClient);
    const MockComet38Client = {
      create: vi.fn().mockReturnValue(mockCometClient)
    } as unknown as typeof Comet38Client;

    const factory = createSigningStargateClientFactory(createRpcClient, MockComet38Client, mockFactory);
    factory(endpoint, signer, { registry, signConfig: SIGN_CONFIG, rpcRequestTimeoutMs: RPC_REQUEST_TIMEOUT_MS });

    expect(mockFactory).toHaveBeenCalledWith(mockCometClient, signer, { registry, signConfig: SIGN_CONFIG });
  });
});

describe(SigningStargateWithUnorderedSupportClient.name, () => {
  it("signs an unordered transaction with a zero sequence and a future timeout", async () => {
    const ttlMs = 120_000;
    const { client } = setup({ ttlMs });
    const before = Date.now();

    const txRaw = await client.signUnordered(createMessages());

    const body = TxBody.decode(txRaw.bodyBytes);
    const authInfo = AuthInfo.decode(txRaw.authInfoBytes);

    expect(body.unordered).toBe(true);
    expect(body.timeoutTimestamp).toBeInstanceOf(Date);
    expect(body.timeoutTimestamp!.getTime()).toBeGreaterThanOrEqual(before + ttlMs);
    expect(authInfo.signerInfos[0].sequence).toBe(0n);
  });

  it("derives the timeout timestamp after gas simulation so estimation latency does not erode the ttl", async () => {
    vi.useFakeTimers();
    try {
      const ttlMs = 120_000;
      const simulationLatencyMs = 5_000;
      const startTime = 1_700_000_000_000;
      vi.setSystemTime(startTime);
      const { client } = setup({ ttlMs, onSimulate: () => vi.setSystemTime(startTime + simulationLatencyMs) });

      const txRaw = await client.signUnordered(createMessages());

      const body = TxBody.decode(txRaw.bodyBytes);
      expect(body.timeoutTimestamp!.getTime()).toBe(startTime + simulationLatencyMs + ttlMs);
    } finally {
      vi.useRealTimers();
    }
  });

  it("estimates gas by simulating the unordered tx body and applies the safety multiplier", async () => {
    const { client, abciQuery } = setup({ gasUsed: 2000, gasMultiplier: 1.2 });

    const txRaw = await client.signUnordered(createMessages());

    // The gas must be simulated for the exact unordered tx that gets broadcast so the estimate accounts for the extra
    // ante-handler nonce write; otherwise the tx lands out of gas (code 11).
    const simulatedTxBytes = SimulateRequest.decode(abciQuery.mock.calls[0][0].data).txBytes;
    expect(TxBody.decode(TxRaw.decode(simulatedTxBytes).bodyBytes).unordered).toBe(true);

    // 2000 simulated gas × 1.2 safety multiplier = 2400.
    expect(AuthInfo.decode(txRaw.authInfoBytes).fee!.gasLimit).toBe(2400n);
  });

  it("uses the provided gas limit verbatim and skips simulation when a gas override is passed", async () => {
    const { client, abciQuery } = setup({ gasMultiplier: 1.3 });

    const txRaw = await client.signUnordered(createMessages(), { gas: 5000 });

    // The gas-recovery path must not re-simulate — the override comes from the actual on-chain gasUsed, which is more
    // reliable than the simulate estimate that under-counted in the first place.
    expect(abciQuery).not.toHaveBeenCalled();
    expect(AuthInfo.decode(txRaw.authInfoBytes).fee!.gasLimit).toBe(5000n);
  });

  it("attaches the fee granter to the signed transaction when provided", async () => {
    const { client } = setup();

    const txRaw = await client.signUnordered(createMessages(), { granter: "akash1granter" });

    expect(AuthInfo.decode(txRaw.authInfoBytes).fee!.granter).toBe("akash1granter");
  });

  it("stamps every gas simulation attempt with a window that opens on that attempt", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const ttlMs = 30_000;
      const startTime = 1_700_000_000_000;
      vi.setSystemTime(startTime);
      const { client, abciQuery, simulateSentAt } = setup({
        ttlMs,
        simulateFailures: [connectionResetError()],
        onSimulate: () => vi.setSystemTime(Date.now() + ttlMs * 2)
      });

      await client.signUnordered(createMessages());

      expect(abciQuery).toHaveBeenCalledTimes(2);
      const stamps = abciQuery.mock.calls.map(call => decodeSimulatedTimeoutTimestamp(call[0].data));
      expect(stamps).toEqual(simulateSentAt.map(sentAt => sentAt + ttlMs));
    } finally {
      vi.useRealTimers();
    }
  });

  it("surfaces the transport failure once the gas simulation retries are exhausted", async () => {
    const { client, abciQuery } = setup({ simulateFailures: Array.from({ length: 4 }, connectionResetError) });

    await expect(client.signUnordered(createMessages())).rejects.toThrow(/socket hang up/);
    expect(abciQuery).toHaveBeenCalledTimes(4);
  });

  it("does not retry a gas simulation that failed for a non-transport reason", async () => {
    const { client, abciQuery } = setup({ simulateFailures: [new Error("Query failed with (18): invalid request")] });

    await expect(client.signUnordered(createMessages())).rejects.toThrow(/invalid request/);
    expect(abciQuery).toHaveBeenCalledTimes(1);
  });

  it("reports a freshly stamped simulation rejected as expired as a clock problem rather than retrying it", async () => {
    const { client, abciQuery } = setup({ simulateFailures: [expiredTxError()] });

    await expect(client.signUnordered(createMessages())).rejects.toThrow(SimulationExpiredError);
    expect(abciQuery).toHaveBeenCalledTimes(1);
  });

  it("reports a message the chain failed to execute in simulation as a failed message execution in the chain's own words", async () => {
    const { client, abciQuery } = setup({ simulateRejection: { code: 6, log: failedMessageExecutionLog() } });

    const signing = client.signUnordered(createMessages());

    await expect(signing).rejects.toBeInstanceOf(MessageExecutionFailedError);
    await expect(signing).rejects.toHaveProperty("message", `Query failed with (6): ${failedMessageExecutionLog()}`);
    expect(abciQuery).toHaveBeenCalledTimes(1);
  });

  it.each([
    { refusal: "an invalid deposit", log: "rpc error: code = Unknown desc = invalid deposit with gas used: '1150': unknown request" },
    { refusal: "an invalid certificate pubkey", log: "rpc error: code = Unknown desc = invalid pubkey value with gas used: '1150': unknown request" },
    {
      refusal: "invalid groups",
      log: "rpc error: code = Unknown desc = Invalid groups: group spec name cannot be empty with gas used: '1150': unknown request"
    }
  ])("reports a message the chain refused in simulation for $refusal as a failed message execution in the chain's own words", async ({ log }) => {
    const { client, abciQuery } = setup({ simulateRejection: { code: 6, log } });

    const signing = client.signUnordered(createMessages());

    await expect(signing).rejects.toBeInstanceOf(MessageExecutionFailedError);
    await expect(signing).rejects.toHaveProperty("message", `Query failed with (6): ${log}`);
    expect(abciQuery).toHaveBeenCalledTimes(1);
  });

  it("leaves a query the node refused outside the simulation as the node reported it", async () => {
    const { client, abciQuery } = setup({ simulateRejection: { code: 18, log: "invalid request" } });

    const signing = client.signUnordered(createMessages());

    await expect(signing).rejects.not.toBeInstanceOf(MessageExecutionFailedError);
    await expect(signing).rejects.toHaveProperty("message", "Query failed with (18): invalid request");
    expect(abciQuery).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      refusal: "a ttl beyond what the node's last block allows",
      log: "rpc error: code = Unknown desc = unordered tx ttl exceeds 10m0s: invalid request [cosmos/cosmos-sdk@v0.53.4/x/auth/ante/sigverify.go:440] with gas used: '2186': unknown request"
    },
    {
      refusal: "a panic the node recovered from",
      log: "rpc error: code = Unknown desc = recovered: runtime error: invalid memory address or nil pointer dereference with gas used: '4120': unknown request"
    }
  ])("leaves a simulation refused for $refusal as the node reported it", async ({ log }) => {
    const { client, abciQuery } = setup({ simulateRejection: { code: 6, log } });

    const signing = client.signUnordered(createMessages());

    await expect(signing).rejects.not.toBeInstanceOf(MessageExecutionFailedError);
    await expect(signing).rejects.toHaveProperty("message", `Query failed with (6): ${log}`);
    expect(abciQuery).toHaveBeenCalledTimes(1);
  });

  it("leaves a simulation refused for its account sequence as the node reported it", async () => {
    const { client, abciQuery } = setup({ simulateRejection: { code: 6, log: sequenceMismatchLog() } });

    const signing = client.signUnordered(createMessages());

    await expect(signing).rejects.not.toBeInstanceOf(MessageExecutionFailedError);
    await expect(signing).rejects.toHaveProperty("message", `Query failed with (6): ${sequenceMismatchLog()}`);
    expect(abciQuery).toHaveBeenCalledTimes(1);
  });

  it.each([
    { failure: "a timeout", error: new DOMException("The operation was aborted due to timeout", "TimeoutError") },
    { failure: "an unreachable node", error: new Error("Bad status on response: 503") }
  ])("surfaces $failure on every gas simulation attempt untouched", async ({ error }) => {
    const { client, abciQuery } = setup({ simulateFailures: Array.from({ length: 4 }, () => error) });

    await expect(client.signUnordered(createMessages())).rejects.toBe(error);
    expect(abciQuery).toHaveBeenCalledTimes(4);
  });

  it("fetches chain id and account data only once across concurrent signs", async () => {
    const { client, wallet, getChainId, getAccount } = setup();

    await Promise.all(Array.from({ length: 4 }, () => client.signUnordered(createMessages())));

    expect(getChainId).toHaveBeenCalledTimes(1);
    expect(getAccount).toHaveBeenCalledTimes(1);
    expect(wallet.getAccounts).toHaveBeenCalledTimes(1);
  });

  function createMessages(): readonly EncodeObject[] {
    return [{ typeUrl: "/test.MsgTest", value: {} }];
  }

  function connectionResetError() {
    return Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
  }

  function expiredTxError() {
    return new Error("Query failed with (6): rpc error: code = Unknown desc = tx timeout with gas used: '0': unknown request");
  }

  function failedMessageExecutionLog() {
    return "rpc error: code = Unknown desc = failed to execute message; message index: 0: account not found [cosmos/cosmos-sdk@v0.53.6/baseapp/baseapp.go:1052] with gas used: '34881': unknown request";
  }

  function sequenceMismatchLog() {
    return "rpc error: code = Unknown desc = account sequence mismatch, expected 15533, got 15532: incorrect account sequence [cosmos/cosmos-sdk@v0.53.3/x/auth/ante/sigverify.go:364] with gas used: '19186': unknown request";
  }

  function decodeSimulatedTimeoutTimestamp(data: Uint8Array) {
    const txBytes = SimulateRequest.decode(data).txBytes;
    return TxBody.decode(TxRaw.decode(txBytes).bodyBytes).timeoutTimestamp!.getTime();
  }

  function setup(input?: {
    ttlMs?: number;
    gasUsed?: number;
    gasMultiplier?: number;
    onSimulate?: () => void;
    simulateFailures?: Error[];
    simulateRejection?: { code: number; log: string };
  }) {
    const address = createAkashAddress();
    const accountNumber = faker.number.int({ min: 1, max: 1000 });
    const gasUsed = input?.gasUsed ?? 2000;

    // A valid 33-byte compressed secp256k1 public key so the real encodeSecp256k1Pubkey pipeline accepts it.
    const pubkey = new Uint8Array(33);
    pubkey[0] = 0x02;

    const wallet = mock<Wallet>({
      getAccounts: vi.fn().mockResolvedValue([{ address, algo: "secp256k1", pubkey }])
    });
    wallet.signDirect.mockImplementation(async (_address, signDoc) => ({
      signature: { pub_key: { type: "", value: "" }, signature: toBase64(new Uint8Array(64)) },
      signed: {
        bodyBytes: signDoc.bodyBytes,
        authInfoBytes: signDoc.authInfoBytes,
        chainId: signDoc.chainId,
        accountNumber: signDoc.accountNumber
      }
    }));

    const registry = mock<Registry>({
      encodeAsAny: vi.fn((message: EncodeObject) => ({
        typeUrl: message.typeUrl,
        value: new TextEncoder().encode(JSON.stringify(message.value))
      }))
    });

    // Gas estimation runs the real #simulateRawTx through the query client, so mock the underlying ABCI query.
    const simulateFailures = [...(input?.simulateFailures ?? [])];
    const simulateSentAt: number[] = [];
    const abciQuery = vi.fn().mockImplementation(async () => {
      simulateSentAt.push(Date.now());
      input?.onSimulate?.();

      const failure = simulateFailures.shift();
      if (failure) throw failure;

      if (input?.simulateRejection) {
        return { ...input.simulateRejection, value: new Uint8Array(), height: 1 };
      }

      return {
        code: 0,
        value: SimulateResponse.encode(SimulateResponse.fromPartial({ gasInfo: { gasUsed: BigInt(gasUsed), gasWanted: BigInt(gasUsed) } })).finish(),
        height: 1
      };
    });
    const cometClient = mock<Comet38Client>({ abciQuery });

    const client = SigningStargateWithUnorderedSupportClient.createWithSigner(cometClient, wallet, {
      registry,
      signConfig: {
        ttlMs: input?.ttlMs ?? 180_000,
        gasMultiplier: input?.gasMultiplier ?? 1.2,
        averageGasPrice: 0.025,
        simulateRetry: { maxAttempts: 3, initialDelayMs: 1, maxDelayMs: 1 }
      }
    });

    const getChainId = vi.spyOn(client, "getChainId").mockResolvedValue("test-chain");
    const getAccount = vi.spyOn(client, "getAccount").mockResolvedValue(mock<Account>({ address, accountNumber }));

    return { client, wallet, registry, cometClient, abciQuery, simulateSentAt, getChainId, getAccount, address, accountNumber };
  }
});

describe(simulateBudgetMs.name, () => {
  it("covers the first attempt, every retry, and the backoff between them", () => {
    expect(simulateBudgetMs(10_000, { maxAttempts: 3, maxDelayMs: 2_000 })).toBe(46_000);
  });

  it("falls back to the shipped retry settings", () => {
    expect(simulateBudgetMs(10_000)).toBe(46_000);
  });
});
