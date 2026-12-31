import { fromBase64, toHex } from "@cosmjs/encoding";
import {
  QueryNextSequenceSendRequest,
  QueryNextSequenceSendResponse,
  QueryPacketCommitmentsRequest,
  QueryPacketCommitmentsResponse
} from "cosmjs-types/ibc/core/channel/v1/query";

import type { Page } from "@src/staking/staking-query";
import { nextKeyOf, pageRequest } from "@src/staking/staking-query";

export const NEXT_SEQUENCE_SEND_PATH = "/ibc.core.channel.v1.Query/NextSequenceSend";
export const PACKET_COMMITMENTS_PATH = "/ibc.core.channel.v1.Query/PacketCommitments";

const TRANSFER_PORT = "transfer";

export function encodeNextSequenceSendRequest(channel: number): string {
  return toHex(QueryNextSequenceSendRequest.encode({ portId: TRANSFER_PORT, channelId: `channel-${channel}` }).finish());
}

/** A channel numbers what it sends from 1 without a gap, so the number it would use next tells how many it has sent. */
export function decodeSentCount(value: string | null): number {
  return Number(QueryNextSequenceSendResponse.decode(value ? fromBase64(value) : new Uint8Array()).nextSequenceSend) - 1;
}

export function encodePacketCommitmentsRequest(channel: number, pageKey: Uint8Array): string {
  return toHex(
    QueryPacketCommitmentsRequest.encode(
      QueryPacketCommitmentsRequest.fromPartial({ portId: TRANSFER_PORT, channelId: `channel-${channel}`, pagination: pageRequest(pageKey) })
    ).finish()
  );
}

/** The chain keeps a commitment for each packet it has sent until it learns how that ended. */
export function decodeWaitingSequences(value: string | null): Page<number> {
  const response = QueryPacketCommitmentsResponse.decode(value ? fromBase64(value) : new Uint8Array());
  return { items: response.commitments.map(({ sequence }) => Number(sequence)), nextKey: nextKeyOf(response.pagination?.nextKey) };
}
