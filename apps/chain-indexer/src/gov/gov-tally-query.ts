import { fromBase64, toHex } from "@cosmjs/encoding";
import { QueryTallyResultRequest, QueryTallyResultResponse } from "cosmjs-types/cosmos/gov/v1/query";

import type { ProposalTally } from "@src/gov/gov-proposal-query";

export const TALLY_PATH = "/cosmos.gov.v1.Query/TallyResult";

export function encodeTallyRequest(proposalId: number): string {
  return toHex(QueryTallyResultRequest.encode(QueryTallyResultRequest.fromPartial({ proposalId: BigInt(proposalId) })).finish());
}

export function decodeTally(value: string | null): ProposalTally | null {
  const { tally } = QueryTallyResultResponse.decode(value ? fromBase64(value) : new Uint8Array());

  return tally ? { yes: tally.yesCount, abstain: tally.abstainCount, no: tally.noCount, noWithVeto: tally.noWithVetoCount } : null;
}
