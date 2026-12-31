import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { EnvConfig } from "@src/config/env.config";
import { BlockSignatures, ConsensusAddresses } from "@src/db/schema";
import type { DecodedBlock } from "@src/pipeline/decoded-block";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { BlockSignaturesWriter } from "@src/signatures/block-signatures-writer.service";
import type { DecodedLastCommit } from "@src/signatures/last-commit";

const VALIDATOR_A = "B1852D17FA66B5382A8F770725CC5B228B357750";
const VALIDATOR_B = "356663F1CF647352E5CDA7318C682C4513931E7C";
const VALIDATOR_C = "3B8CB3CF4B640911262089180D77A53D9C19B4EE";

describe(BlockSignaturesWriter.name, () => {
  it("stores each committed height once however often its block is committed", async () => {
    const { commit, readSignatures, readAddressIds } = await setup();
    const blocks = [
      buildBlock({ height: 101, commit: { height: 100, signed: [VALIDATOR_A], nil: [VALIDATOR_B], missed: [VALIDATOR_C], unidentifiedMissedCount: 1 } }),
      buildBlock({ height: 102, commit: { height: 101, signed: [VALIDATOR_A, VALIDATOR_C], nil: [], missed: [VALIDATOR_B], unidentifiedMissedCount: 0 } })
    ];

    await commit(blocks);
    await commit(blocks.slice(0, 1));
    await commit(blocks);

    const ids = await readAddressIds();
    expect(await readSignatures()).toEqual([
      {
        height: 100,
        signedValidatorIds: [ids[VALIDATOR_A]],
        nilValidatorIds: [ids[VALIDATOR_B]],
        missedValidatorIds: [ids[VALIDATOR_C]],
        unidentifiedMissedCount: 1
      },
      {
        height: 101,
        signedValidatorIds: [ids[VALIDATOR_A], ids[VALIDATOR_C]],
        nilValidatorIds: [],
        missedValidatorIds: [ids[VALIDATOR_B]],
        unidentifiedMissedCount: 0
      }
    ]);
  });

  it("interns each consensus address once across writers", async () => {
    const { commit, readAddressIds } = await setup();
    const block = buildBlock({ height: 201, commit: { height: 200, signed: [VALIDATOR_A, VALIDATOR_B], nil: [], missed: [], unidentifiedMissedCount: 0 } });

    await commit([block]);
    await setup({ keepRows: true }).then(other => other.commit([block]));

    expect(Object.keys(await readAddressIds())).toEqual([VALIDATOR_A, VALIDATOR_B]);
  });

  it("writes nothing for a block older than the window's horizon or one that commits no earlier block", async () => {
    const { commit, readSignatures } = await setup({ windowBlocks: 10 });
    const commitAt = (height: number): DecodedLastCommit => ({ height, signed: [VALIDATOR_A], nil: [], missed: [], unidentifiedMissedCount: 0 });

    await commit([
      buildBlock({ height: 301, commit: commitAt(300), ageMs: 121_000 }),
      buildBlock({ height: 302, commit: commitAt(301), ageMs: 119_000 }),
      buildBlock({ height: 303, commit: null })
    ]);

    expect((await readSignatures()).map(row => row.height)).toEqual([301]);
  });

  async function setup(input?: { windowBlocks?: number; keepRows?: boolean }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    if (!input?.keepRows) {
      await db.execute(sql`TRUNCATE ${BlockSignatures}, ${ConsensusAddresses} RESTART IDENTITY`);
    }
    const writer = new BlockSignaturesWriter(db, mock<EnvConfig>({ VALIDATOR_SIGNATURE_WINDOW_BLOCKS: input?.windowBlocks ?? 10_000 }));

    return {
      commit: async (blocks: DecodedBlock[]) => {
        const rows = await writer.prepare(blocks);
        await db.transaction(tx => writer.write(tx, rows));
      },
      readSignatures: () => db.select().from(BlockSignatures).orderBy(BlockSignatures.height),
      readAddressIds: async () => {
        const rows = await db.select().from(ConsensusAddresses).orderBy(ConsensusAddresses.id);
        return Object.fromEntries(rows.map(row => [row.hexAddress, row.id]));
      }
    };
  }

  function buildBlock(input: { height: number; commit: DecodedLastCommit | null; ageMs?: number }): DecodedBlock {
    return {
      height: input.height,
      datetime: new Date(Date.now() - (input.ageMs ?? 0)),
      hash: Buffer.alloc(32),
      parentHash: null,
      proposerAddress: VALIDATOR_A,
      transactions: [],
      blockEvents: [],
      explorerBlockEvents: [],
      validatorPowers: [],
      lastCommit: input.commit
    };
  }
});
