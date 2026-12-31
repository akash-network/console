import { fromHex, toBase64 } from "@cosmjs/encoding";
import { State } from "cosmjs-types/ibc/core/channel/v1/channel";
import { QueryChannelsRequest, QueryChannelsResponse } from "cosmjs-types/ibc/core/channel/v1/query";
import { QueryClientStatesResponse, QueryClientStatusRequest, QueryClientStatusResponse } from "cosmjs-types/ibc/core/client/v1/query";
import { QueryConnectionsResponse } from "cosmjs-types/ibc/core/connection/v1/query";
import { ClientState } from "cosmjs-types/ibc/lightclients/tendermint/v1/tendermint";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { CHANNELS_PATH, CLIENT_STATES_PATH, CLIENT_STATUS_PATH, CONNECTIONS_PATH } from "@src/ibc/ibc-channels-query";
import { IbcChannelsJob } from "@src/jobs/ibc-channels/ibc-channels.job";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { IbcChannelsRepository } from "@src/services/ibc-channels/ibc-channels.repository";

const HEIGHT = 30_074_277;
const NEXT_PAGE_KEY = new Uint8Array([9]);

describe(IbcChannelsJob.name, () => {
  it("saves the channels of every page with their chain and the status of its client", async () => {
    const { job, repository, logger } = setup();

    await job.run(new AbortController().signal);

    expect(repository.save).toHaveBeenCalledWith([
      { channel: 9, state: "open", counterpartyChannel: "channel-1", client: "07-tendermint-18", chainId: "osmosis-1", clientStatus: "active" },
      { channel: 26, state: "open", counterpartyChannel: "channel-1", client: "07-tendermint-18", chainId: "osmosis-1", clientStatus: "active" },
      { channel: 72, state: "opening", counterpartyChannel: "channel-1", client: "07-tendermint-134", chainId: null, clientStatus: null },
      { channel: 8, state: "opening", counterpartyChannel: "channel-1", client: "07-tendermint-18", chainId: "osmosis-1", clientStatus: null }
    ]);
    expect(logger.info).toHaveBeenCalledWith({ event: "IBC_CHANNELS_WRITTEN", height: HEIGHT, channels: 4 });
  });

  it("asks at one height, and once for each client of an open channel", async () => {
    const { job, rpc } = setup();

    await job.run(new AbortController().signal);

    expect(new Set(rpc.abciQuery.mock.calls.map(([, , height]) => height))).toEqual(new Set([HEIGHT]));
    const statusCalls = rpc.abciQuery.mock.calls.filter(([path]) => path === CLIENT_STATUS_PATH);
    expect(statusCalls.map(([, request]) => QueryClientStatusRequest.decode(fromHex(request)).clientId)).toEqual(["07-tendermint-18"]);
  });

  it("leaves out a channel over a connection the chain does not list", async () => {
    const { job, repository } = setup({ connections: [] });

    await job.run(new AbortController().signal);

    expect(repository.save).toHaveBeenCalledWith([]);
  });

  it("saves nothing once it is stopped", async () => {
    const { job, repository } = setup();
    const controller = new AbortController();
    controller.abort(new Error("stopped"));

    await expect(job.run(controller.signal)).rejects.toThrow("stopped");
    expect(repository.save).not.toHaveBeenCalled();
  });

  it("asks for no more statuses once it is stopped", async () => {
    const controller = new AbortController();
    const { job, repository } = setup({ onClientStates: () => controller.abort(new Error("stopped")) });

    await expect(job.run(controller.signal)).rejects.toThrow("stopped");
    expect(repository.save).not.toHaveBeenCalled();
  });

  function setup(input: { connections?: Array<{ id: string; clientId: string }>; onClientStates?: () => void } = {}) {
    const channelPages = [
      { channels: [channel(9, State.STATE_OPEN, "connection-14"), channel(26, State.STATE_OPEN, "connection-14")], pagination: { nextKey: NEXT_PAGE_KEY } },
      { channels: [channel(72, State.STATE_INIT, "connection-80"), channel(8, State.STATE_INIT, "connection-14")] }
    ];
    const connections = input.connections ?? [
      { id: "connection-14", clientId: "07-tendermint-18" },
      { id: "connection-80", clientId: "07-tendermint-134" }
    ];
    const clientState = {
      typeUrl: "/ibc.lightclients.tendermint.v1.ClientState",
      value: ClientState.encode(ClientState.fromPartial({ chainId: "osmosis-1" })).finish()
    };

    const answers: Record<string, (request: string) => Uint8Array> = {
      [CHANNELS_PATH]: request => {
        const pageIndex = QueryChannelsRequest.decode(fromHex(request)).pagination?.key.length ? 1 : 0;
        return QueryChannelsResponse.encode(QueryChannelsResponse.fromPartial(channelPages[pageIndex])).finish();
      },
      [CONNECTIONS_PATH]: () => QueryConnectionsResponse.encode(QueryConnectionsResponse.fromPartial({ connections })).finish(),
      [CLIENT_STATES_PATH]: () => {
        input.onClientStates?.();
        return QueryClientStatesResponse.encode(
          QueryClientStatesResponse.fromPartial({ clientStates: [{ clientId: "07-tendermint-18", clientState }] })
        ).finish();
      },
      [CLIENT_STATUS_PATH]: () => QueryClientStatusResponse.encode({ status: "Active" }).finish()
    };

    const rpc = mock<RpcClientPool>();
    rpc.getTipHeight.mockResolvedValue(HEIGHT);
    rpc.abciQuery.mockImplementation(async (path, request) => ({ code: 0, log: "", height: String(HEIGHT), value: toBase64(answers[path](request)) }));
    const repository = mock<IbcChannelsRepository>();
    const logger = mock<LoggerService>();

    return { job: new IbcChannelsJob(rpc, repository, logger), rpc, repository, logger };
  }

  function channel(number: number, state: State, connection: string) {
    return { channelId: `channel-${number}`, portId: "transfer", state, counterparty: { channelId: "channel-1" }, connectionHops: [connection] };
  }
});
