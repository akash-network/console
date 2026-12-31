import { fromBase64 } from "@cosmjs/encoding";
import { QueryTallyResultResponse } from "cosmjs-types/cosmos/gov/v1/query";
import { MsgVote } from "cosmjs-types/cosmos/gov/v1beta1/tx";
import { QueryValidatorsResponse } from "cosmjs-types/cosmos/staking/v1beta1/query";
import { BondStatus } from "cosmjs-types/cosmos/staking/v1beta1/staking";
import { TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { MsgTransfer } from "cosmjs-types/ibc/applications/transfer/v1/tx";
import { QueryChannelsResponse } from "cosmjs-types/ibc/core/channel/v1/query";
import { createHash } from "node:crypto";

import { FIRST_HEIGHT, LAST_HEIGHT, PROPOSAL_HEIGHT, readRecording } from "./recorded-chain";

interface BlockAnswer {
  result: { block_id: { hash: string }; block: { header: { proposer_address: string }; data: { txs: string[] } } };
}

interface ResultsAnswer {
  result: { txs_results: Array<{ code?: number }> | null };
}

interface StateAnswer {
  result: { response: { value: string } };
}

const recording = readRecording();

/** What the recording says, read without any of the indexer's code, so that the pages are compared with the chain and not with themselves. */
export const blocks = [PROPOSAL_HEIGHT, ...Array.from({ length: LAST_HEIGHT - FIRST_HEIGHT + 1 }, (_, index) => FIRST_HEIGHT + index)].map(height => {
  const { block_id, block } = (recording[`/block?height=${height}`] as BlockAnswer).result;
  const { txs_results: results } = (recording[`/block_results?height=${height}`] as ResultsAnswer).result;
  return {
    height,
    hash: block_id.hash,
    transactions: block.data.txs.map((encoded, index) => {
      const raw = fromBase64(encoded);
      return {
        height,
        hash: createHash("sha256").update(raw).digest("hex").toUpperCase(),
        code: results?.[index].code ?? 0,
        messages: TxBody.decode(TxRaw.decode(raw).bodyBytes).messages
      };
    })
  };
});

export const transactions = blocks.flatMap(block => block.transactions);

export const vote = findMessage("/cosmos.gov.v1beta1.MsgVote", MsgVote.decode);
export const transfer = findMessage("/ibc.applications.transfer.v1.MsgTransfer", MsgTransfer.decode);

export const tally = QueryTallyResultResponse.decode(stateOf("/cosmos.gov.v1.Query/TallyResult")).tally;
export const channels = QueryChannelsResponse.decode(stateOf("/ibc.core.channel.v1.Query/Channels")).channels;
export const activeValidators = QueryValidatorsResponse.decode(stateOf("/cosmos.staking.v1beta1.Query/Validators"))
  .validators.filter(({ status }) => status === BondStatus.BOND_STATUS_BONDED)
  .sort((a, b) => Number(BigInt(b.tokens) - BigInt(a.tokens)));

function findMessage<T>(typeUrl: string, decode: (value: Uint8Array) => T) {
  for (const { messages, ...transaction } of transactions) {
    const message = messages.find(message => message.typeUrl === typeUrl);
    if (message) return { ...transaction, message: decode(message.value) };
  }
  throw new Error(`No ${typeUrl} in the recorded blocks`);
}

function stateOf(queryPath: string): Uint8Array {
  const [, answer] = Object.entries(recording).find(([request]) => request.startsWith(`/abci_query?path="${queryPath}"`))!;
  return fromBase64((answer as StateAnswer).result.response.value);
}
