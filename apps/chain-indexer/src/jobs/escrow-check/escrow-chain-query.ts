import { QueryDeploymentsRequest, QueryDeploymentsResponse } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { QueryLeasesRequest, QueryLeasesResponse } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import { fromBase64, toHex } from "@cosmjs/encoding";

import { decFromString } from "@src/akash/dec";
import type { EscrowAccount, EscrowPayment } from "@src/jobs/escrow-check/escrow-diff";
import type { Page } from "@src/staking/staking-query";

export const ACTIVE_DEPLOYMENTS_PATH = "/akash.deployment.v1beta4.Query/Deployments";
export const OPEN_LEASES_PATH = "/akash.market.v1beta5.Query/Leases";
/** A reclaiming lease is paid until its deadline closes it, and the node lists it only under its own state. */
export const OPEN_LEASE_STATES = ["active", "reclaiming"] as const;

export type OpenLeaseState = (typeof OPEN_LEASE_STATES)[number];

const ACTIVE = "active";
const PAGE_LIMIT = 500n;

export function encodeActiveDeploymentsRequest(pageKey: Uint8Array): string {
  return toHex(QueryDeploymentsRequest.encode(QueryDeploymentsRequest.fromPartial({ filters: { state: ACTIVE }, pagination: pageRequest(pageKey) })).finish());
}

export function encodeOpenLeasesRequest(state: OpenLeaseState, pageKey: Uint8Array): string {
  return toHex(QueryLeasesRequest.encode(QueryLeasesRequest.fromPartial({ filters: { state }, pagination: pageRequest(pageKey) })).finish());
}

export function decodeActiveDeployments(value: string | null): Page<EscrowAccount> {
  if (!value) {
    return { items: [], nextKey: null };
  }
  const response = QueryDeploymentsResponse.decode(fromBase64(value));
  return {
    items: response.deployments.map(({ deployment, escrowAccount }) => ({
      owner: deployment?.id?.owner ?? "",
      dseq: String(deployment?.id?.dseq ?? ""),
      funds: (escrowAccount?.state?.funds ?? []).reduce((total, fund) => total + decFromString(fund.amount), 0n)
    })),
    nextKey: nextKeyOf(response.pagination)
  };
}

export function decodeOpenLeases(value: string | null): Page<EscrowPayment> {
  if (!value) {
    return { items: [], nextKey: null };
  }
  const response = QueryLeasesResponse.decode(fromBase64(value));
  return {
    items: response.leases.map(({ lease, escrowPayment }) => ({
      owner: lease?.id?.owner ?? "",
      dseq: String(lease?.id?.dseq ?? ""),
      gseq: lease?.id?.gseq ?? 0,
      oseq: lease?.id?.oseq ?? 0,
      bseq: lease?.id?.bseq ?? 0,
      provider: lease?.id?.provider ?? "",
      withdrawn: decFromString(escrowPayment?.state?.withdrawn?.amount ?? "0"),
      balance: decFromString(escrowPayment?.state?.balance?.amount ?? "0")
    })),
    nextKey: nextKeyOf(response.pagination)
  };
}

function pageRequest(key: Uint8Array) {
  return { key, offset: 0n, limit: PAGE_LIMIT, countTotal: false, reverse: false };
}

function nextKeyOf(pagination: { nextKey: Uint8Array } | undefined): Uint8Array | null {
  return pagination?.nextKey?.length ? pagination.nextKey : null;
}
