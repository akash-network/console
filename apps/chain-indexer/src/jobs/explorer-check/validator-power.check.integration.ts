import { toBase64 } from "@cosmjs/encoding";
import { PubKey } from "cosmjs-types/cosmos/crypto/ed25519/keys";
import { QueryValidatorsResponse } from "cosmjs-types/cosmos/staking/v1beta1/query";
import { BondStatus } from "cosmjs-types/cosmos/staking/v1beta1/staking";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { Blocks, IndexerState, ValidatorPowerDays } from "@src/db/schema";
import { consensusHexAddress, ED25519_PUBKEY_TYPE } from "@src/genesis/genesis-address";
import { ChainStateReader } from "@src/jobs/explorer-check/chain-state-reader.service";
import { ValidatorPowerCheck } from "@src/jobs/explorer-check/validator-power.check";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { RpcAbciQueryResult } from "@src/rpc/rpc-types";

const HEIGHT = 5_000;
const [ALPHA, BETA, GAMMA] = [1, 2, 3].map(seed => {
  const key = new Uint8Array(32).fill(seed);
  return { key, hexAddress: consensusHexAddress(ED25519_PUBKEY_TYPE, toBase64(key)) };
});
const { BOND_STATUS_BONDED, BOND_STATUS_UNBONDING } = BondStatus;

type Power = Pick<typeof ValidatorPowerDays.$inferInsert, "hexAddress" | "day" | "power" | "height">;

const STARTING_POWERS: Power[] = [
  { hexAddress: ALPHA.hexAddress, day: "2021-03-08", power: 9, height: 0 },
  { hexAddress: BETA.hexAddress, day: "2021-03-08", power: 4, height: 0 }
];

describe(ValidatorPowerCheck.name, () => {
  it("takes the last power of each validator and a whole token for each on the chain", async () => {
    const { check, rpc, signal } = await setup({
      index: [...STARTING_POWERS, { hexAddress: ALPHA.hexAddress, day: "2026-12-01", power: 12, height: 4_000 }],
      chain: [
        { ...ALPHA, tokens: "12999999" },
        { ...BETA, tokens: "4000000" }
      ]
    });

    expect(await check.run(signal)).toEqual({ status: "compared", height: HEIGHT, compared: 2, differences: [] });
    expect(rpc.abciQuery).toHaveBeenCalledWith("/cosmos.staking.v1beta1.Query/Validators", expect.any(String), HEIGHT);
  });

  it("leaves out the validators neither side counts as active", async () => {
    const { check, signal } = await setup({
      index: [...STARTING_POWERS, { hexAddress: BETA.hexAddress, day: "2026-12-01", power: 0, height: 4_000 }],
      chain: [
        { ...ALPHA, tokens: "9000000" },
        { ...BETA, tokens: "4000000", status: BOND_STATUS_UNBONDING }
      ]
    });

    expect(await check.run(signal)).toMatchObject({ compared: 1, differences: [] });
  });

  it("finds a power that differs and a validator only one side counts as active", async () => {
    const { check, signal } = await setup({
      index: STARTING_POWERS,
      chain: [
        { ...ALPHA, tokens: "8000000" },
        { ...GAMMA, tokens: "3000000" }
      ]
    });

    expect(await check.run(signal)).toMatchObject({
      differences: [
        { subject: "active set", field: ALPHA.hexAddress, chain: "8", index: "9" },
        { subject: "active set", field: GAMMA.hexAddress, chain: "3", index: null },
        { subject: "active set", field: BETA.hexAddress, chain: null, index: "4" }
      ]
    });
  });

  it("waits until the powers the chain started with are known", async () => {
    const withoutStart = await setup({ index: [{ hexAddress: ALPHA.hexAddress, day: "2021-03-08", power: 9, height: 1 }], chain: [] });
    expect(await withoutStart.check.run(withoutStart.signal)).toEqual({ status: "skipped", reason: "incomplete-history" });
    expect(withoutStart.rpc.abciQuery).not.toHaveBeenCalled();

    const empty = await setup({ index: [], chain: [] });
    expect(await empty.check.run(empty.signal)).toEqual({ status: "skipped", reason: "incomplete-history" });
  });

  it("waits while a replay rebuilds the powers", async () => {
    const { check, db, signal } = await setup({ index: STARTING_POWERS, chain: [] });
    await db.insert(IndexerState).values({ stream: "replay:staking", lastHeight: 10, updatedAt: new Date() });

    expect(await check.run(signal)).toEqual({ status: "skipped", reason: "under-replay" });
  });

  async function setup(input: { index: Power[]; chain: Array<{ key: Uint8Array; tokens: string; status?: BondStatus }> }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(IndexerState);
    await db.delete(ValidatorPowerDays);
    await db.delete(Blocks);

    await db.insert(IndexerState).values({ stream: "sync", lastHeight: HEIGHT, updatedAt: new Date() });
    await db
      .insert(Blocks)
      .values({ height: 1, datetime: new Date("2021-03-08T15:00:00Z"), hash: Buffer.from("aa", "hex"), proposerAddress: "AA", txCount: 0 });
    if (input.index.length > 0) await db.insert(ValidatorPowerDays).values(input.index);

    const rpc = mock<RpcClientPool>();
    const validators = input.chain.map(({ key, tokens, status }, index) => ({
      operatorAddress: `akashvaloper1${index}`,
      consensusPubkey: { typeUrl: "/cosmos.crypto.ed25519.PubKey", value: PubKey.encode(PubKey.fromPartial({ key })).finish() },
      status: status ?? BOND_STATUS_BONDED,
      tokens,
      delegatorShares: "0"
    }));
    rpc.abciQuery.mockResolvedValue(
      mock<RpcAbciQueryResult["response"]>({ value: toBase64(QueryValidatorsResponse.encode(QueryValidatorsResponse.fromPartial({ validators })).finish()) })
    );

    return { check: new ValidatorPowerCheck(db, new ChainStateReader(rpc, mock<LoggerService>())), db, rpc, signal: new AbortController().signal };
  }
});
