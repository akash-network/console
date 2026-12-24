import { MsgSubmitProposal } from "cosmjs-types/cosmos/gov/v1/tx";
import { AuthInfo, TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { eq } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Messages, Proposals, Transactions } from "@src/db/schema";
import { BlockCommitterService } from "@src/pipeline/block-committer.service";
import { BlockDecoderService } from "@src/pipeline/block-decoder.service";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { RpcBlockResult, RpcBlockResultsResult } from "@src/rpc/rpc-types";

const UINT64_MAX = "18446744073709551615";

describe("committing chain-supplied strings", () => {
  it("stores a transaction whose memo, message body and events carry NUL characters, and a uint64 timeout height, without halting", async () => {
    const { decoder, committer, db } = setup();
    const block = decoder.decode(
      buildBlock(buildProposalTx({ memo: "pay\u0000me", title: "free\u0000money" })),
      buildBlockResults({ gasWanted: UINT64_MAX, proposalId: "7\u0000" })
    );

    await committer.commit(block);

    const [transaction] = await db.select().from(Transactions).where(eq(Transactions.height, 5));
    expect(transaction).toMatchObject({ memo: "payme", timeoutHeight: UINT64_MAX, gasWanted: Number.MAX_SAFE_INTEGER });
    const [message] = await db.select().from(Messages).where(eq(Messages.height, 5));
    expect(message.body).toMatchObject({ title: "freemoney" });
    const [proposal] = await db.select().from(Proposals);
    expect(proposal).toMatchObject({ id: 7, title: "freemoney" });
  });

  function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    const decoder = container.resolve(BlockDecoderService);
    const committer = container.resolve(BlockCommitterService);
    return { decoder, committer, db };
  }

  function buildProposalTx(input: { memo: string; title: string }): string {
    const message = MsgSubmitProposal.fromPartial({ proposer: "akash1proposer", title: input.title, summary: "s", metadata: "", initialDeposit: [] });
    const bodyBytes = TxBody.encode(
      TxBody.fromPartial({
        messages: [{ typeUrl: "/cosmos.gov.v1.MsgSubmitProposal", value: MsgSubmitProposal.encode(message).finish() }],
        memo: input.memo,
        timeoutHeight: BigInt(UINT64_MAX)
      })
    ).finish();
    const authInfoBytes = AuthInfo.encode(AuthInfo.fromPartial({ fee: { amount: [], gasLimit: BigInt(UINT64_MAX) }, signerInfos: [] })).finish();
    return Buffer.from(TxRaw.encode(TxRaw.fromPartial({ bodyBytes, authInfoBytes, signatures: [new Uint8Array(64)] })).finish()).toString("base64");
  }

  function buildBlock(tx: string): RpcBlockResult {
    return {
      block_id: { hash: "CC".repeat(32) },
      block: {
        header: { height: "5", time: "2026-12-08T00:00:00Z", proposer_address: "PROPOSER", last_block_id: { hash: "DD".repeat(32) } },
        data: { txs: [tx] }
      }
    };
  }

  function buildBlockResults(input: { gasWanted: string; proposalId: string }): RpcBlockResultsResult {
    return {
      height: "5",
      txs_results: [
        {
          code: 0,
          gas_used: "1",
          gas_wanted: input.gasWanted,
          events: [
            {
              type: "submit_proposal",
              attributes: [
                { key: "proposal_id", value: input.proposalId },
                { key: "msg_index", value: "0" }
              ]
            }
          ]
        }
      ]
    };
  }
});
