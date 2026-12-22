import { createProviderSDK } from "@akashnetwork/provider-stream-sdk";
import type { Status as ProviderStatus } from "@akashnetwork/provider-stream-sdk/private-types/provider.akash.v1";
import { inject, singleton } from "tsyringe";

import type { LoggerFactory } from "@src/providers/logger-factory.provider";
import { LOGGER_FACTORY } from "@src/providers/logger-factory.provider";
import { mapProviderStatusToClusterState } from "@src/services/provider-stream-factory/stream-status-mapper";
import { ChainProvider } from "@src/types/chain-provider";
import type { ClusterState } from "@src/types/inventory";

@singleton()
export class ProviderStreamFactory {
  readonly #logger;
  readonly #sdks = new Map<string, ReturnType<typeof createProviderSDK>>();

  constructor(@inject(LOGGER_FACTORY) loggerFactory: LoggerFactory) {
    this.#logger = loggerFactory({ context: "ProviderStreamFactory" });
  }

  async openStatusStream(provider: ChainProvider, signal: AbortSignal): Promise<AsyncIterable<ClusterState>> {
    const url = new URL(provider.hostUri);
    url.port = "8444";
    let sdk = this.#sdks.get(provider.hostUri);
    if (!sdk) {
      sdk = createProviderSDK({
        baseUrl: url.toString(),
        transportOptions: {
          pingIdleConnection: true,
          idleConnectionTimeoutMs: 60 * 1000
        }
      });
      this.#sdks.set(provider.hostUri, sdk);
    }

    const openedAt = Date.now();
    const stream = await sdk.akash.provider.v1.streamStatus(undefined, { signal });
    this.#logger.debug({ event: "STREAM_OPENED", owner: provider.owner, msSinceCreate: Date.now() - openedAt });

    return this.#mapInventory(stream, provider, openedAt);
  }

  async *#mapInventory(stream: AsyncIterable<ProviderStatus>, provider: ChainProvider, openedAt: number): AsyncIterable<ClusterState> {
    let isFirstMessage = true;
    for await (const status of stream) {
      if (isFirstMessage) {
        isFirstMessage = false;
        this.#logger.debug({
          event: "STREAM_FIRST_MESSAGE_RECEIVED",
          owner: provider.owner,
          msSinceOpen: Date.now() - openedAt,
          hasInventoryCluster: !!status.cluster?.inventory
        });
      }
      if (status.cluster?.inventory) {
        yield mapProviderStatusToClusterState(status);
      }
    }
  }

  async disposeProvider(hostUri: string): Promise<void> {
    const sdk = this.#sdks.get(hostUri);
    if (sdk) {
      this.#sdks.delete(hostUri);
      await sdk[Symbol.asyncDispose]();
      this.#logger.debug({ event: "PROVIDER_SDK_DISPOSED", hostUri });
    }
  }

  async dispose(): Promise<void> {
    this.#logger.debug({ event: "PROVIDER_STREAM_FACTORY_START_DISPOSE" });
    await Promise.all(Array.from(this.#sdks.values(), sdk => sdk[Symbol.asyncDispose]()));
    this.#sdks.clear();
    this.#logger.debug({ event: "PROVIDER_STREAM_FACTORY_DISPOSED" });
  }
}
