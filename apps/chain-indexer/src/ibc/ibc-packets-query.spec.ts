import { fromHex, toBase64 } from "@cosmjs/encoding";
import {
  QueryNextSequenceSendRequest,
  QueryNextSequenceSendResponse,
  QueryPacketCommitmentsRequest,
  QueryPacketCommitmentsResponse
} from "cosmjs-types/ibc/core/channel/v1/query";
import { describe, expect, it } from "vitest";

import { decodeSentCount, decodeWaitingSequences, encodeNextSequenceSendRequest, encodePacketCommitmentsRequest } from "@src/ibc/ibc-packets-query";

const PAGE_KEY = new Uint8Array([7]);

describe("ibc-packets-query", () => {
  it("asks about a channel of the transfer module", () => {
    expect(QueryNextSequenceSendRequest.decode(fromHex(encodeNextSequenceSendRequest(9)))).toEqual({ portId: "transfer", channelId: "channel-9" });
    expect(QueryPacketCommitmentsRequest.decode(fromHex(encodePacketCommitmentsRequest(9, PAGE_KEY)))).toMatchObject({
      portId: "transfer",
      channelId: "channel-9",
      pagination: { key: PAGE_KEY }
    });
  });

  it("tells how many packets were sent from the number the next one gets", () => {
    const value = toBase64(QueryNextSequenceSendResponse.encode(QueryNextSequenceSendResponse.fromPartial({ nextSequenceSend: 489_199n })).finish());

    expect(decodeSentCount(value)).toBe(489_198);
  });

  it("lists the packets that still wait", () => {
    const value = toBase64(
      QueryPacketCommitmentsResponse.encode(
        QueryPacketCommitmentsResponse.fromPartial({ commitments: [{ sequence: 10n }, { sequence: 12n }], pagination: { nextKey: PAGE_KEY } })
      ).finish()
    );

    expect(decodeWaitingSequences(value)).toEqual({ items: [10, 12], nextKey: PAGE_KEY });
    expect(decodeWaitingSequences(null)).toEqual({ items: [], nextKey: null });
  });
});
