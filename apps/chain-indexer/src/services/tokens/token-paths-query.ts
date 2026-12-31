import { fromBase64, toHex } from "@cosmjs/encoding";
import { QueryDenomsMetadataRequest, QueryDenomsMetadataResponse } from "cosmjs-types/cosmos/bank/v1beta1/query";

import type { Page } from "@src/staking/staking-query";

export const TOKEN_PATHS_PATH = "/cosmos.bank.v1beta1.Query/DenomsMetadata";

const PAGE_LIMIT = 1000n;

export interface TokenPath {
  denom: string;
  path: string;
}

export function encodeTokenPathsRequest(pageKey: Uint8Array): string {
  return toHex(
    QueryDenomsMetadataRequest.encode(
      QueryDenomsMetadataRequest.fromPartial({ pagination: { key: pageKey, offset: 0n, limit: PAGE_LIMIT, countTotal: false, reverse: false } })
    ).finish()
  );
}

/** The transfer module describes each token that arrived, with the path it came by as the unit to display. */
export function decodeTokenPaths(value: string | null): Page<TokenPath> {
  const { metadatas, pagination } = QueryDenomsMetadataResponse.decode(fromBase64(value ?? ""));

  return {
    items: metadatas.map(({ base, display }) => ({ denom: base, path: display })),
    nextKey: pagination && pagination.nextKey.length > 0 ? pagination.nextKey : null
  };
}
