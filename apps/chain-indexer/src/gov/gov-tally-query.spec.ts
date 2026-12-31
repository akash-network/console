import { fromHex, toBase64 } from "@cosmjs/encoding";
import { QueryTallyResultRequest, QueryTallyResultResponse } from "cosmjs-types/cosmos/gov/v1/query";
import { describe, expect, it } from "vitest";

import { decodeTally, encodeTallyRequest } from "@src/gov/gov-tally-query";

describe("encodeTallyRequest", () => {
  it("asks for one proposal", () => {
    expect(QueryTallyResultRequest.decode(fromHex(encodeTallyRequest(354))).proposalId).toBe(354n);
  });
});

describe("decodeTally", () => {
  it("reads each option", () => {
    const tally = { yesCount: "4", abstainCount: "3", noCount: "2", noWithVetoCount: "1" };
    const value = toBase64(QueryTallyResultResponse.encode(QueryTallyResultResponse.fromPartial({ tally })).finish());

    expect(decodeTally(value)).toEqual({ yes: "4", abstain: "3", no: "2", noWithVeto: "1" });
  });

  it("returns null for an answer without a tally", () => {
    expect(decodeTally(null)).toBeNull();
  });
});
