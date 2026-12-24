import { Staking_QueryParamsResponse } from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { fromHex, toBase64, toUtf8 } from "@cosmjs/encoding";
import { QueryTotalSupplyRequest, QueryTotalSupplyResponse } from "cosmjs-types/cosmos/bank/v1beta1/query";
import { GetNodeInfoResponse } from "cosmjs-types/cosmos/base/tendermint/v1beta1/query";
import { QueryCommunityPoolResponse } from "cosmjs-types/cosmos/distribution/v1beta1/query";
import { QueryAnnualProvisionsResponse, QueryInflationResponse } from "cosmjs-types/cosmos/mint/v1beta1/query";
import { QueryPoolResponse } from "cosmjs-types/cosmos/staking/v1beta1/query";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { NetworkInfoJob } from "@src/jobs/network-info/network-info.job";
import {
  ANNUAL_PROVISIONS_PATH,
  COMMUNITY_POOL_PATH,
  INFLATION_PATH,
  NODE_INFO_PATH,
  PARAMS_QUERIES,
  STAKING_POOL_PATH,
  TOTAL_SUPPLY_PATH
} from "@src/network-info/network-info-query";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { NetworkInfoRepository } from "@src/services/network-info/network-info.repository";

const HEIGHT = 30_046_056;
const NEXT_PAGE_KEY = new Uint8Array([9]);
const NODE_INFO = {
  defaultNodeInfo: { network: "akashnet-2", version: "0.38.26" },
  applicationVersion: { version: "v2.4.1", cosmosSdkVersion: "v0.53.9-akash.0" }
};

describe(NetworkInfoJob.name, () => {
  it("saves the supply, staking pool, inflation, community pool and params read at the tip height", async () => {
    const { job, repository } = setup();

    await job.run(new AbortController().signal);

    expect(repository.save).toHaveBeenCalledWith({
      height: HEIGHT,
      time: new Date("2026-12-20T20:40:41.162Z"),
      supply: [
        { denom: "uakt", amount: "300" },
        { denom: "uact", amount: "20" }
      ],
      bondDenom: "uakt",
      bondedTokens: "75",
      notBondedTokens: "20",
      bondedRatio: "0.250000000000000000",
      inflation: "0.040000000000000000",
      annualProvisions: "12.000000000000000000",
      communityPool: [{ denom: "uakt", amount: "5.500000000000000000" }],
      params: expect.objectContaining({ staking: { bond_denom: "uakt" }, bank: {}, wasm: {} }),
      software: { chainId: "akashnet-2", akash: "2.4.1", cosmosSdk: "0.53.9-akash.0", cometBft: "0.38.26" }
    });
  });

  it("stores every module's params under its module name", async () => {
    const { job, repository } = setup();

    await job.run(new AbortController().signal);

    expect(Object.keys(repository.save.mock.calls[0][0].params)).toEqual(PARAMS_QUERIES.map(query => query.module));
  });

  it("pins every query to the tip height and pages the supply from the cursor of the previous page", async () => {
    const { job, rpc } = setup();

    await job.run(new AbortController().signal);

    expect(rpc.abciQuery.mock.calls.every(([, , height]) => height === HEIGHT)).toBe(true);
    const supplyPageKeys = rpc.abciQuery.mock.calls
      .filter(([path]) => path === TOTAL_SUPPLY_PATH)
      .map(([, dataHex]) => QueryTotalSupplyRequest.decode(fromHex(dataHex)).pagination?.key);
    expect(supplyPageKeys).toEqual([new Uint8Array(), NEXT_PAGE_KEY]);
  });

  it("fails the run when the node does not say what it runs", async () => {
    const { job, repository } = setup({ hasNodeInfo: false });

    await expect(job.run(new AbortController().signal)).rejects.toThrow("does not say what it runs");

    expect(repository.save).not.toHaveBeenCalled();
  });

  it("logs the written snapshot", async () => {
    const { job, logger } = setup();

    await job.run(new AbortController().signal);

    expect(logger.info).toHaveBeenCalledWith({ event: "NETWORK_INFO_SNAPSHOT_WRITTEN", height: HEIGHT, denoms: 2 });
  });

  it("logs a snapshot a newer one already superseded", async () => {
    const { job, logger } = setup({ superseded: true });

    await job.run(new AbortController().signal);

    expect(logger.info).toHaveBeenCalledWith({ event: "NETWORK_INFO_SNAPSHOT_SUPERSEDED", height: HEIGHT, denoms: 2 });
  });

  it("fails the run and keeps the previous snapshot when a query fails", async () => {
    const { job, repository } = setup({ failingPath: "/akash.bme.v1.Query/Params" });

    await expect(job.run(new AbortController().signal)).rejects.toThrow("abci_query failed");

    expect(repository.save).not.toHaveBeenCalled();
  });

  it("stops querying once the run is aborted", async () => {
    const { job, rpc, repository } = setup();
    const controller = new AbortController();
    controller.abort(new Error("timed out"));

    await expect(job.run(controller.signal)).rejects.toThrow("timed out");

    expect(rpc.abciQuery).not.toHaveBeenCalled();
    expect(repository.save).not.toHaveBeenCalled();
  });

  function setup(input: { failingPath?: string; superseded?: boolean; hasNodeInfo?: boolean } = {}) {
    const responses = new Map<string, (dataHex: string) => string | null>([
      [TOTAL_SUPPLY_PATH, totalSupplyPage],
      [STAKING_POOL_PATH, () => encode(QueryPoolResponse, { pool: { bondedTokens: "75", notBondedTokens: "20" } })],
      [INFLATION_PATH, () => encode(QueryInflationResponse, { inflation: toUtf8("40000000000000000") })],
      [ANNUAL_PROVISIONS_PATH, () => encode(QueryAnnualProvisionsResponse, { annualProvisions: toUtf8("12000000000000000000") })],
      [COMMUNITY_POOL_PATH, () => encode(QueryCommunityPoolResponse, { pool: [{ denom: "uakt", amount: "5500000000000000000" }] })],
      [NODE_INFO_PATH, () => (input.hasNodeInfo === false ? null : encode(GetNodeInfoResponse, NODE_INFO))],
      ["/cosmos.staking.v1beta1.Query/Params", () => encode(Staking_QueryParamsResponse, { params: { bondDenom: "uakt" } })]
    ]);
    const rpc = mock<RpcClientPool>();
    rpc.getStatus.mockResolvedValue({
      node_info: { network: "akashnet-2" },
      sync_info: { latest_block_height: String(HEIGHT), latest_block_time: "2026-12-20T20:40:41.162665862Z" }
    });
    rpc.abciQuery.mockImplementation(async (path, dataHex) => {
      if (path === input.failingPath) {
        throw new Error(`abci_query failed for ${path}`);
      }
      return { value: responses.get(path)?.(dataHex) ?? null };
    });
    const repository = mock<NetworkInfoRepository>();
    repository.save.mockResolvedValue(!input.superseded);
    const logger = mock<LoggerService>();
    const job = new NetworkInfoJob(rpc, repository, logger);

    return { job, rpc, repository, logger };
  }

  function totalSupplyPage(dataHex: string): string {
    const isFirstPage = QueryTotalSupplyRequest.decode(fromHex(dataHex)).pagination?.key.length === 0;
    return isFirstPage
      ? encode(QueryTotalSupplyResponse, { supply: [{ denom: "uakt", amount: "300" }], pagination: { nextKey: NEXT_PAGE_KEY } })
      : encode(QueryTotalSupplyResponse, { supply: [{ denom: "uact", amount: "20" }] });
  }

  function encode<T>(type: { fromPartial(object: object): T; encode(message: T): { finish(): Uint8Array } }, object: object): string {
    return toBase64(type.encode(type.fromPartial(object)).finish());
  }
});
