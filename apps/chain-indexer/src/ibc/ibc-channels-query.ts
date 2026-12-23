import { fromBase64, toHex } from "@cosmjs/encoding";
import type { PageRequest, PageResponse } from "cosmjs-types/cosmos/base/query/v1beta1/pagination";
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

import { stripNulCharacters } from "@src/lib/strip-nul-characters";
import type { Page } from "@src/staking/staking-query";

export const CHANNELS_PATH = "/ibc.core.channel.v1.Query/Channels";
export const CONNECTIONS_PATH = "/ibc.core.connection.v1.Query/Connections";
export const CLIENT_STATES_PATH = "/ibc.core.client.v1.Query/ClientStates";
export const CLIENT_STATUS_PATH = "/ibc.core.client.v1.Query/ClientStatus";

const PAGE_LIMIT = 500n;
const TRANSFER_PORT = "transfer";
const TENDERMINT_CLIENT_TYPE = "/ibc.lightclients.tendermint.v1.ClientState";

export type IbcChannelState = "opening" | "open" | "closed";
export type IbcClientStatus = "active" | "expired" | "frozen" | "unknown";

export interface TransferChannel {
  channel: number;
  state: IbcChannelState;
  counterpartyChannel: string | null;
  connection: string;
}

export interface Connection {
  id: string;
  client: string;
}

export interface FollowedChain {
  client: string;
  chainId: string;
}

export function encodeChannelsRequest(pageKey: Uint8Array): string {
  return toHex(QueryChannelsRequest.encode(QueryChannelsRequest.fromPartial({ pagination: pageRequest(pageKey) })).finish());
}

export function encodeConnectionsRequest(pageKey: Uint8Array): string {
  return toHex(QueryConnectionsRequest.encode(QueryConnectionsRequest.fromPartial({ pagination: pageRequest(pageKey) })).finish());
}

export function encodeClientStatesRequest(pageKey: Uint8Array): string {
  return toHex(QueryClientStatesRequest.encode(QueryClientStatesRequest.fromPartial({ pagination: pageRequest(pageKey) })).finish());
}

export function encodeClientStatusRequest(clientId: string): string {
  return toHex(QueryClientStatusRequest.encode({ clientId }).finish());
}

/** Contracts open channels from ports of their own, which carry no tokens of the transfer module. */
export function decodeTransferChannels(value: string | null): Page<TransferChannel> {
  const { channels, pagination } = QueryChannelsResponse.decode(fromBase64(value ?? ""));

  return {
    items: channels
      .filter(({ portId }) => portId === TRANSFER_PORT)
      .map(({ channelId, state, counterparty, connectionHops }) => ({
        channel: Number(channelId.replace("channel-", "")),
        state: toChannelState(state),
        counterpartyChannel: stripNulCharacters(counterparty.channelId) || null,
        connection: connectionHops[0]
      })),
    nextKey: nextKeyOf(pagination)
  };
}

export function decodeConnections(value: string | null): Page<Connection> {
  const { connections, pagination } = QueryConnectionsResponse.decode(fromBase64(value ?? ""));

  return { items: connections.map(({ id, clientId }) => ({ id, client: clientId })), nextKey: nextKeyOf(pagination) };
}

/** The chain id is what the other chain calls itself, which nobody checks. */
export function decodeFollowedChains(value: string | null): Page<FollowedChain> {
  const { clientStates, pagination } = QueryClientStatesResponse.decode(fromBase64(value ?? ""));

  return {
    items: clientStates.flatMap(({ clientId, clientState }) =>
      clientState?.typeUrl === TENDERMINT_CLIENT_TYPE ? [{ client: clientId, chainId: stripNulCharacters(ClientState.decode(clientState.value).chainId) }] : []
    ),
    nextKey: nextKeyOf(pagination)
  };
}

export function decodeClientStatus(value: string | null): IbcClientStatus {
  const status = QueryClientStatusResponse.decode(fromBase64(value ?? "")).status.toLowerCase();
  return status === "active" || status === "expired" || status === "frozen" ? status : "unknown";
}

/** A channel that is being upgraded still carries packets, under states the installed types do not list. */
function toChannelState(state: State): IbcChannelState {
  if (state === State.STATE_CLOSED) return "closed";
  return state === State.STATE_INIT || state === State.STATE_TRYOPEN || state === State.STATE_UNINITIALIZED_UNSPECIFIED ? "opening" : "open";
}

function pageRequest(key: Uint8Array): PageRequest {
  return { key, offset: 0n, limit: PAGE_LIMIT, countTotal: false, reverse: false };
}

function nextKeyOf(pagination: PageResponse | undefined): Uint8Array | null {
  return pagination && pagination.nextKey.length > 0 ? pagination.nextKey : null;
}
