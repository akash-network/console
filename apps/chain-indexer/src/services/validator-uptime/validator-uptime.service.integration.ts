import { toBech32 } from "@cosmjs/encoding";
import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { EnvConfig } from "@src/config/env.config";
import { Blocks, BlockSignatures, ConsensusAddresses, Validators } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { ValidatorUptimeService } from "@src/services/validator-uptime/validator-uptime.service";

const HEX_A = "AA".repeat(20);
const HEX_B = "BB".repeat(20);
const HEX_C = "CC".repeat(20);
const HEX_D = "DD".repeat(20);
const OPERATOR_A = "akashvaloper1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const OPERATOR_B = "akashvaloper1bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const OPERATOR_D = "akashvaloper1ddddddddddddddddddddddddddddddddddddddd";
const OPERATOR_WITHOUT_KEY = "akashvaloper1eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const WINDOW_BLOCKS = 5;

describe(ValidatorUptimeService.name, () => {
  describe("list", () => {
    it("counts each validator's signed and missed heights over the window, most missed first", async () => {
      const { service } = await setup({ seeded: true });

      expect(await service.list()).toEqual({
        window: WINDOW_BLOCKS,
        fromHeight: 3,
        toHeight: 7,
        validators: [
          { operatorAddress: OPERATOR_A, hexAddress: HEX_A, moniker: "alpha", signed: 4, missed: 1, ratio: 0.8 },
          { operatorAddress: null, hexAddress: HEX_C, moniker: null, signed: 2, missed: 1, ratio: 2 / 3 },
          { operatorAddress: OPERATOR_B, hexAddress: HEX_B, moniker: "bravo", signed: 5, missed: 0, ratio: 1 }
        ]
      });
    });

    it("reports an empty window before the first commit is stored", async () => {
      const { service } = await setup({ seeded: false });

      expect(await service.list()).toEqual({ window: WINDOW_BLOCKS, fromHeight: null, toHeight: null, validators: [] });
    });
  });

  describe("get", () => {
    it("returns a validator's uptime and its signature and proposals at each recent height", async () => {
      const { service } = await setup({ seeded: true });

      expect(await service.get(OPERATOR_A)).toEqual({
        operatorAddress: OPERATOR_A,
        hexAddress: HEX_A,
        moniker: "alpha",
        uptime: { window: WINDOW_BLOCKS, fromHeight: 3, toHeight: 7, signed: 4, missed: 1, ratio: 0.8 },
        recentBlocks: [
          { height: 7, signature: "commit", proposed: false },
          { height: 6, signature: "missed", proposed: true },
          { height: 5, signature: "commit", proposed: false },
          { height: 4, signature: "commit", proposed: false },
          { height: 3, signature: "commit", proposed: false }
        ]
      });
    });

    it("finds a validator by its bech32 consensus address even without an indexed validator", async () => {
      const { service } = await setup({ seeded: true });

      expect(await service.get(toBech32("akashvalcons", Buffer.from(HEX_C, "hex")))).toMatchObject({
        operatorAddress: null,
        hexAddress: HEX_C,
        moniker: null,
        uptime: { signed: 2, missed: 1 },
        recentBlocks: [
          { height: 7, signature: "commit" },
          { height: 6, signature: "none" },
          { height: 5, signature: "commit" },
          { height: 4, signature: "none" },
          { height: 3, signature: "missed" }
        ]
      });
    });

    it("finds a validator by its hex consensus address and reports a nil precommit", async () => {
      const { service } = await setup({ seeded: true });

      const uptime = await service.get(HEX_B.toLowerCase());

      expect(uptime).toMatchObject({ operatorAddress: OPERATOR_B, uptime: { signed: 5, missed: 0, ratio: 1 } });
      expect(uptime?.recentBlocks[3]).toEqual({ height: 4, signature: "nil", proposed: true });
    });

    it("reports no signed or missed heights for an indexed validator that signed none of the stored commits", async () => {
      const { service } = await setup({ seeded: true });

      const uptime = await service.get(OPERATOR_D);

      expect(uptime?.uptime).toEqual({ window: WINDOW_BLOCKS, fromHeight: 3, toHeight: 7, signed: 0, missed: 0, ratio: null });
      expect(uptime?.recentBlocks.map(block => block.signature)).toEqual(["none", "none", "none", "none", "none"]);
    });

    it("reports an empty window for a validator before the first commit is stored", async () => {
      const { service } = await setup({ seeded: false });

      expect(await service.get(OPERATOR_A)).toEqual({
        operatorAddress: OPERATOR_A,
        hexAddress: HEX_A,
        moniker: "alpha",
        uptime: { window: WINDOW_BLOCKS, fromHeight: null, toHeight: null, signed: 0, missed: 0, ratio: null },
        recentBlocks: []
      });
    });

    it.each([
      ["an operator address nobody has", "akashvaloper1zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"],
      ["a validator without a consensus key", OPERATOR_WITHOUT_KEY],
      ["a consensus address that never signed and no validator has", "EE".repeat(20)],
      ["a consensus address with an invalid checksum", "akashvalcons1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq"],
      ["a consensus address with non-zero padding", "akashvalcons1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqpwkxp7u"]
    ])("finds nothing for %s", async (_, address) => {
      const { service } = await setup({ seeded: true });

      expect(await service.get(address)).toBeNull();
    });
  });

  async function setup(input: { seeded: boolean }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.execute(sql`TRUNCATE ${BlockSignatures}, ${ConsensusAddresses}, ${Validators}, ${Blocks} RESTART IDENTITY CASCADE`);
    await db.insert(Validators).values([
      { operatorAddress: OPERATOR_A, hexAddress: HEX_A, moniker: "alpha" },
      { operatorAddress: OPERATOR_B, hexAddress: HEX_B, moniker: "bravo" },
      { operatorAddress: OPERATOR_D, hexAddress: HEX_D, moniker: "delta" },
      { operatorAddress: OPERATOR_WITHOUT_KEY, hexAddress: null, moniker: "echo" }
    ]);

    if (input.seeded) {
      await seedSignatures(db);
    }

    return { service: new ValidatorUptimeService(db, mock<EnvConfig>({ VALIDATOR_SIGNATURE_WINDOW_BLOCKS: WINDOW_BLOCKS })) };
  }

  async function seedSignatures(db: ChainDatabase) {
    const ids = Object.fromEntries(
      (
        await db
          .insert(ConsensusAddresses)
          .values([{ hexAddress: HEX_A }, { hexAddress: HEX_B }, { hexAddress: HEX_C }])
          .returning()
      ).map(row => [row.hexAddress, row.id])
    );
    const commit = (height: number, signed: string[], nil: string[], missed: string[]) => ({
      height,
      signedValidatorIds: signed.map(hex => ids[hex]),
      nilValidatorIds: nil.map(hex => ids[hex]),
      missedValidatorIds: missed.map(hex => ids[hex]),
      unidentifiedMissedCount: 0
    });

    await db
      .insert(BlockSignatures)
      .values([
        commit(1, [HEX_B], [], [HEX_A]),
        commit(2, [HEX_B], [], [HEX_A]),
        commit(3, [HEX_A, HEX_B], [], [HEX_C]),
        commit(4, [HEX_A], [HEX_B], []),
        commit(5, [HEX_A, HEX_B, HEX_C], [], []),
        commit(6, [HEX_B], [], [HEX_A]),
        commit(7, [HEX_A, HEX_B, HEX_C], [], [])
      ]);
    await db.insert(Blocks).values(
      [3, 4, 5, 6, 7, 8].map(height => ({
        height,
        datetime: new Date(Date.UTC(2026, 11, 20, 0, 0, height)),
        hash: Buffer.alloc(32, height),
        proposerAddress: height === 6 ? HEX_A : HEX_B,
        txCount: 0
      }))
    );
  }
});
