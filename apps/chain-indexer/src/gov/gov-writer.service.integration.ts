import { eq, sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, Proposals } from "@src/db/schema";
import { deriveGovChanges } from "@src/gov/gov-deriver";
import { GovWriter } from "@src/gov/gov-writer.service";
import type { DecodedBlock, DecodedEvent } from "@src/pipeline/decoded-block";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

const PROPOSER = "akash1proposer";
const DEPOSITOR = "akash1depositor";
const VOTER = "akash1voter";
const SUBMITTED_AT = new Date("2026-11-01T10:00:00Z");
const VOTING_STARTED_AT = new Date("2026-11-02T08:30:00Z");

describe(GovWriter.name, () => {
  it("stamps the voting start from the deposit that met the min deposit and carries the proposal to its result", async () => {
    const { commit, readProposal } = await setup();

    for (const block of lifecycleBlocks()) {
      await commit([block]);
    }

    expect(await readProposal(7)).toEqual({
      status: "passed",
      submitTime: SUBMITTED_AT,
      votingStartTime: VOTING_STARTED_AT,
      totalDeposit: [{ denom: "uakt", amount: "1500" }]
    });
  });

  it("writes the same proposal when its blocks are committed again in one batch", async () => {
    const { commit, readProposal } = await setup();
    for (const block of lifecycleBlocks()) {
      await commit([block]);
    }
    const committedOnce = await readProposal(7);

    await commit(lifecycleBlocks());

    expect(await readProposal(7)).toEqual(committedOnce);
  });

  it("keeps an expedited proposal the chain rejected in voting", async () => {
    const { commit, readProposal } = await setup();
    const [submitted, votingStarted] = lifecycleBlocks();

    await commit([
      submitted,
      votingStarted,
      block({ height: 400, blockEvents: [event("active_proposal", { proposal_id: "7", proposal_result: "expedited_proposal_rejected" })] })
    ]);

    expect(await readProposal(7)).toMatchObject({ status: "voting_period", votingStartTime: VOTING_STARTED_AT });
  });

  function lifecycleBlocks(): DecodedBlock[] {
    return [
      block({
        height: 100,
        datetime: SUBMITTED_AT,
        messages: [
          { typeUrl: "/cosmos.gov.v1.MsgSubmitProposal", body: { proposer: PROPOSER, title: "Upgrade", initialDeposit: [{ denom: "uakt", amount: "1000" }] } }
        ],
        txEvents: [event("submit_proposal", { proposal_id: "7" }, 0)]
      }),
      block({
        height: 200,
        datetime: VOTING_STARTED_AT,
        messages: [{ typeUrl: "/cosmos.gov.v1.MsgDeposit", body: { proposalId: "7", depositor: DEPOSITOR, amount: [{ denom: "uakt", amount: "500" }] } }],
        txEvents: [event("proposal_deposit", { amount: "500uakt", proposal_id: "7" }, 0), event("proposal_deposit", { voting_period_start: "7" }, 0)]
      }),
      block({ height: 300, messages: [{ typeUrl: "/cosmos.gov.v1.MsgVote", body: { proposalId: "7", voter: VOTER, option: 1 } }] }),
      block({ height: 400, blockEvents: [event("active_proposal", { proposal_id: "7", proposal_result: "proposal_passed" })] })
    ];
  }

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.execute(sql`TRUNCATE cosmos.proposals, cosmos.proposal_votes, cosmos.proposal_deposits, cosmos.accounts CASCADE`);
    const accounts = await db
      .insert(Accounts)
      .values([PROPOSER, DEPOSITOR, VOTER].map(address => ({ address })))
      .returning();
    const accountIds = new Map(accounts.map(account => [account.address, account.id]));
    const writer = container.resolve(GovWriter);

    return {
      commit: (blocks: DecodedBlock[]) => db.transaction(tx => writer.write(tx, blocks.map(deriveGovChanges), accountIds)),
      readProposal: async (id: number) => {
        const [proposal] = await db
          .select({
            status: Proposals.status,
            submitTime: Proposals.submitTime,
            votingStartTime: Proposals.votingStartTime,
            totalDeposit: Proposals.totalDeposit
          })
          .from(Proposals)
          .where(eq(Proposals.id, id));
        return proposal;
      }
    };
  }
});

function block(input: {
  height: number;
  datetime?: Date;
  messages?: { typeUrl: string; body: unknown }[];
  txEvents?: DecodedEvent[];
  blockEvents?: DecodedEvent[];
}): DecodedBlock {
  const messages = input.messages ?? [];
  return {
    height: input.height,
    datetime: input.datetime ?? new Date(SUBMITTED_AT.getTime() + input.height * 1_000),
    hash: Buffer.alloc(0),
    parentHash: null,
    proposerAddress: "P",
    transactions:
      messages.length > 0
        ? [
            {
              index: 0,
              hash: Buffer.alloc(0),
              code: 0,
              gasUsed: 0,
              gasWanted: 0,
              fee: [],
              messages: messages.map((message, index) => ({ index, typeUrl: message.typeUrl, body: message.body })),
              events: input.txEvents ?? [],
              signerAddresses: [],
              feePayer: null,
              feeGranter: null,
              memo: null,
              timeoutHeight: null,
              signers: [],
              codespace: null,
              errorLog: null,
              explorerEvents: []
            }
          ]
        : [],
    blockEvents: input.blockEvents ?? [],
    explorerBlockEvents: [],
    validatorPowers: [],
    lastCommit: null
  };
}

function event(type: string, attributes: Record<string, string>, msgIndex?: number): DecodedEvent {
  return msgIndex === undefined ? { type, attributes } : { type, attributes, msgIndex };
}
