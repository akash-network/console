import { fromHex, toBase64 } from "@cosmjs/encoding";
import { State } from "cosmjs-types/ibc/core/channel/v1/channel";
import { QueryChannelsRequest, QueryChannelsResponse } from "cosmjs-types/ibc/core/channel/v1/query";
import {
  QueryClientStatesRequest,
  QueryClientStatesResponse,
  QueryClientStatusRequest,
  QueryClientStatusResponse
} from "cosmjs-types/ibc/core/client/v1/query";
import { QueryConnectionsRequest, QueryConnectionsResponse } from "cosmjs-types/ibc/core/connection/v1/query";
import { ClientState } from "cosmjs-types/ibc/lightclients/tendermint/v1/tendermint";
import { describe, expect, it } from "vitest";

import {
  decodeClientStatus,
  decodeConnections,
  decodeFollowedChains,
  decodeTransferChannels,
  encodeChannelsRequest,
  encodeClientStatesRequest,
  encodeClientStatusRequest,
  encodeConnectionsRequest
} from "@src/ibc/ibc-channels-query";

const PAGE_KEY = new Uint8Array([7]);
const LAST_PAGE = { nextKey: new Uint8Array(), total: 0n };

describe("ibc channels query", () => {
  it.each([
    ["channels", encodeChannelsRequest, QueryChannelsRequest],
    ["connections", encodeConnectionsRequest, QueryConnectionsRequest],
    ["clients", encodeClientStatesRequest, QueryClientStatesRequest]
  ])("asks for the page of %s after a key", (_, encode, request) => {
    expect(request.decode(fromHex(encode(PAGE_KEY))).pagination).toMatchObject({ key: PAGE_KEY, limit: 500n });
  });

  it("asks for the status of a client", () => {
    expect(QueryClientStatusRequest.decode(fromHex(encodeClientStatusRequest("07-tendermint-18")))).toEqual({ clientId: "07-tendermint-18" });
  });

  it("reads the channels of the transfer module and leaves out those of contracts", () => {
    const page = decodeTransferChannels(
      toBase64(
        QueryChannelsResponse.encode(
          QueryChannelsResponse.fromPartial({
            channels: [
              {
                channelId: "channel-9",
                portId: "transfer",
                state: State.STATE_OPEN,
                counterparty: { channelId: "channel-1" },
                connectionHops: ["connection-14"]
              },
              { channelId: "channel-10", portId: "wasm.akash1contract", state: State.STATE_OPEN, counterparty: {}, connectionHops: ["connection-15"] },
              { channelId: "channel-72", portId: "transfer", state: State.STATE_INIT, counterparty: { channelId: "" }, connectionHops: ["connection-16"] }
            ],
            pagination: { nextKey: PAGE_KEY }
          })
        ).finish()
      )
    );

    expect(page).toEqual({
      items: [
        { channel: 9, state: "open", counterpartyChannel: "channel-1", connection: "connection-14" },
        { channel: 72, state: "opening", counterpartyChannel: null, connection: "connection-16" }
      ],
      nextKey: PAGE_KEY
    });
  });

  it.each([
    [State.STATE_UNINITIALIZED_UNSPECIFIED, "opening"],
    [State.STATE_INIT, "opening"],
    [State.STATE_TRYOPEN, "opening"],
    [State.STATE_OPEN, "open"],
    [State.STATE_CLOSED, "closed"],
    [5, "open"]
  ])("tells channel state %s as %s", (state, expected) => {
    const response = QueryChannelsResponse.fromPartial({
      channels: [{ channelId: "channel-1", portId: "transfer", counterparty: {}, connectionHops: ["connection-1"] }]
    });
    response.channels[0].state = state;

    expect(decodeTransferChannels(toBase64(QueryChannelsResponse.encode(response).finish())).items[0].state).toBe(expected);
  });

  it("reads which client each connection runs over", () => {
    const response = QueryConnectionsResponse.fromPartial({ connections: [{ id: "connection-14", clientId: "07-tendermint-18" }], pagination: LAST_PAGE });

    expect(decodeConnections(toBase64(QueryConnectionsResponse.encode(response).finish()))).toEqual({
      items: [{ id: "connection-14", client: "07-tendermint-18" }],
      nextKey: null
    });
  });

  it("reads what the chain behind each client calls itself and leaves out clients of another kind", () => {
    const response = QueryClientStatesResponse.fromPartial({
      clientStates: [
        {
          clientId: "07-tendermint-18",
          clientState: {
            typeUrl: "/ibc.lightclients.tendermint.v1.ClientState",
            value: ClientState.encode(ClientState.fromPartial({ chainId: "osmosis-1\u0000" })).finish()
          }
        },
        { clientId: "06-solomachine-1", clientState: { typeUrl: "/ibc.lightclients.solomachine.v3.ClientState", value: new Uint8Array([255]) } },
        { clientId: "07-tendermint-19" }
      ]
    });

    expect(decodeFollowedChains(toBase64(QueryClientStatesResponse.encode(response).finish()))).toEqual({
      items: [{ client: "07-tendermint-18", chainId: "osmosis-1" }],
      nextKey: null
    });
  });

  it.each([
    ["Active", "active"],
    ["Expired", "expired"],
    ["Frozen", "frozen"],
    ["Unauthorized", "unknown"]
  ])("tells client status %s as %s", (status, expected) => {
    expect(decodeClientStatus(toBase64(QueryClientStatusResponse.encode({ status }).finish()))).toBe(expected);
  });

  it("reads empty answers", () => {
    expect(decodeTransferChannels(null)).toEqual({ items: [], nextKey: null });
    expect(decodeConnections(null)).toEqual({ items: [], nextKey: null });
    expect(decodeFollowedChains(null)).toEqual({ items: [], nextKey: null });
    expect(decodeClientStatus(null)).toBe("unknown");
  });
});
