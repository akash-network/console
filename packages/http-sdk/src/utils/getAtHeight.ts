import type { AxiosResponse } from "axios";

import type { HttpClient } from "./httpClient";

export interface ChainHeight {
  height: number;
}

const BLOCK_HEIGHT_HEADER = "x-cosmos-block-height";

/** A node answers from the state it had at the given height only while it still keeps that state. */
export function getAtHeight<T>(httpClient: HttpClient, url: string, at?: ChainHeight): Promise<AxiosResponse<T>> {
  return at ? httpClient.get<T>(url, { headers: { [BLOCK_HEIGHT_HEADER]: String(at.height) } }) : httpClient.get<T>(url);
}
