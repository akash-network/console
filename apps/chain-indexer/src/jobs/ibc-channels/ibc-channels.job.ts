import { inject, singleton } from "tsyringe";

import type { IbcClientStatus } from "@src/ibc/ibc-channels-query";
import {
  CHANNELS_PATH,
  CLIENT_STATES_PATH,
  CLIENT_STATUS_PATH,
  CONNECTIONS_PATH,
  decodeClientStatus,
  decodeConnections,
  decodeFollowedChains,
  decodeTransferChannels,
  encodeChannelsRequest,
  encodeClientStatesRequest,
  encodeClientStatusRequest,
  encodeConnectionsRequest
} from "@src/ibc/ibc-channels-query";
import { mapWithConcurrency } from "@src/lib/map-with-concurrency/map-with-concurrency";
import { LoggerService } from "@src/providers/logging.provider";
import { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import { IbcChannelsRepository } from "@src/services/ibc-channels/ibc-channels.repository";
import type { Page } from "@src/staking/staking-query";

const STATUS_CONCURRENCY = 4;

/** Reads which channels tokens can move over, the chain at the other end of each and whether Akash still follows that chain. */
@singleton()
export class IbcChannelsJob {
  readonly #rpc: RpcClientPool;
  readonly #repository: IbcChannelsRepository;
  readonly #logger: LoggerService;

  constructor(
    @inject(RpcClientPool) rpc: RpcClientPool,
    @inject(IbcChannelsRepository) repository: IbcChannelsRepository,
    @inject(LoggerService) logger: LoggerService
  ) {
    this.#rpc = rpc;
    this.#repository = repository;
    this.#logger = logger;
    this.#logger.setContext("IBC_CHANNELS");
  }

  async run(signal: AbortSignal): Promise<void> {
    const height = await this.#rpc.getTipHeight();
    const channels = await this.#fetchAll(CHANNELS_PATH, encodeChannelsRequest, decodeTransferChannels, height, signal);
    const connections = await this.#fetchAll(CONNECTIONS_PATH, encodeConnectionsRequest, decodeConnections, height, signal);
    const chains = await this.#fetchAll(CLIENT_STATES_PATH, encodeClientStatesRequest, decodeFollowedChains, height, signal);

    const clientByConnection = new Map(connections.map(({ id, client }) => [id, client]));
    const chainIdByClient = new Map(chains.map(({ client, chainId }) => [client, chainId]));
    const channelsWithClient = channels.flatMap(({ connection, ...channel }) => {
      const client = clientByConnection.get(connection);
      return client === undefined ? [] : [{ ...channel, client, chainId: chainIdByClient.get(client) ?? null }];
    });
    const statusByClient = await this.#fetchStatuses(
      channelsWithClient.flatMap(({ state, client }) => (state === "open" ? client : [])),
      height,
      signal
    );

    await this.#repository.save(
      channelsWithClient.map(channel => ({ ...channel, clientStatus: (channel.state === "open" && statusByClient.get(channel.client)) || null }))
    );
    this.#logger.info({ event: "IBC_CHANNELS_WRITTEN", height, channels: channelsWithClient.length });
  }

  async #fetchStatuses(clients: string[], height: number, signal: AbortSignal): Promise<Map<string, IbcClientStatus>> {
    const statuses = await mapWithConcurrency([...new Set(clients)], STATUS_CONCURRENCY, async client => {
      signal.throwIfAborted();
      const { value } = await this.#rpc.abciQuery(CLIENT_STATUS_PATH, encodeClientStatusRequest(client), height);
      return [client, decodeClientStatus(value)] as const;
    });
    return new Map(statuses);
  }

  async #fetchAll<T>(
    path: string,
    encode: (pageKey: Uint8Array) => string,
    decode: (value: string | null) => Page<T>,
    height: number,
    signal: AbortSignal
  ): Promise<T[]> {
    const items: T[] = [];
    let pageKey: Uint8Array | null = new Uint8Array();

    while (pageKey) {
      signal.throwIfAborted();
      const page = decode((await this.#rpc.abciQuery(path, encode(pageKey), height)).value);
      items.push(...page.items);
      pageKey = page.nextKey;
    }

    return items;
  }
}
