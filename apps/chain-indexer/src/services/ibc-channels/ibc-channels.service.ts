import groupBy from "lodash/groupBy";
import keyBy from "lodash/keyBy";
import sumBy from "lodash/sumBy";
import { inject, singleton } from "tsyringe";

import type { IbcChannelList } from "@src/http-schemas/ibc-channels.schema";
import type { Token } from "@src/http-schemas/tokens.schema";
import type { IbcTransferDirection } from "@src/ibc/ibc-transfer-events";
import { provenChainName } from "@src/ibc/proven-chains";
import type { IbcTraffic } from "@src/services/ibc-channels/ibc-channels.repository";
import { IbcChannelsRepository } from "@src/services/ibc-channels/ibc-channels.repository";
import { TokensService } from "@src/services/tokens/tokens.service";

const MILLISECONDS_PER_DAY = 86_400_000;
const WINDOW_DAYS = [1, 7, 30];

/** Every channel tokens can move over with the chain at its other end, named only when proven, and its traffic of late. */
@singleton()
export class IbcChannelsService {
  readonly #repository: IbcChannelsRepository;
  readonly #tokens: TokensService;

  constructor(@inject(IbcChannelsRepository) repository: IbcChannelsRepository, @inject(TokensService) tokens: TokensService) {
    this.#repository = repository;
    this.#tokens = tokens;
  }

  async list(now = new Date()): Promise<IbcChannelList | null> {
    const [channels, traffic, lastTransfers, waitingByChannel, tokenList] = await Promise.all([
      this.#repository.list(),
      this.#repository.listTraffic(WINDOW_DAYS.map(days => new Date(now.getTime() - days * MILLISECONDS_PER_DAY))),
      this.#repository.listLastTransfers(),
      this.#repository.countWaiting(),
      this.#tokens.list(now)
    ]);
    if (channels.length === 0) return null;

    const tokenByDenom = new Map(tokenList?.tokens.map(token => [token.denom, token]));
    const trafficByKey = groupBy(traffic, ({ channel, direction, windowIndex }) => `${channel}/${direction}/${windowIndex}`);
    const lastTransferByKey = keyBy(lastTransfers, ({ channel, direction }) => `${channel}/${direction}`);
    const describeDirection = (channel: number, direction: IbcTransferDirection) => {
      const [day, week, month] = WINDOW_DAYS.map((_, windowIndex) => summarize(trafficByKey[`${channel}/${direction}/${windowIndex}`] ?? [], tokenByDenom));
      return { lastTransferAt: lastTransferByKey[`${channel}/${direction}`]?.time.toISOString() ?? null, day, week, month };
    };

    return {
      checkedAt: channels[0].checkedAt.toISOString(),
      channels: channels.map(({ checkedAt: _, ...channel }) => ({
        ...channel,
        chainName: provenChainName(channel.client, channel.chainId),
        waiting: waitingByChannel.get(channel.channel) ?? 0,
        arrivals: describeDirection(channel.channel, "in"),
        departures: describeDirection(channel.channel, "out")
      }))
    };
  }
}

function summarize(traffic: IbcTraffic[], tokenByDenom: Map<string, Token>) {
  const values = traffic.map(({ denom, received, receivedAmount }) => ({ received, valueUsd: toUsd(receivedAmount, tokenByDenom.get(denom)) }));

  return {
    transfers: sumBy(traffic, "transfers"),
    arrived: sumBy(traffic, "received"),
    failed: sumBy(traffic, "failed"),
    valueUsd: sumBy(values, ({ valueUsd }) => valueUsd ?? 0),
    withoutPrice: sumBy(values, ({ received, valueUsd }) => (valueUsd === null ? received : 0))
  };
}

function toUsd(amount: string, token: Token | undefined): number | null {
  return token && token.priceUsd !== null && token.decimals !== null ? (Number(amount) / 10 ** token.decimals) * token.priceUsd : null;
}
