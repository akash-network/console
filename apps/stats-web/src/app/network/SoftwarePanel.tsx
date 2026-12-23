"use client";
import { TESTNET_ID } from "@akashnetwork/chain-sdk/web";
import { netConfig } from "@akashnetwork/net";

import { Panel, PanelTitle } from "@/components/stats/Panel";
import { EMPTY_VALUE } from "@/lib/statsFormat/statsFormat";
import type { NetworkInfo } from "@/services/explorer-api/explorer-api.service";
import { networkStore } from "@/store/network.store";

export function SoftwarePanel({ software }: { software: NetworkInfo["software"] }) {
  const chainId = networkStore.useSelectedNetwork()?.chainId;
  const { rpcUrls, apiUrls } = listPublicEndpoints();

  return (
    <Panel label="Chain and software" className="grid gap-6 px-5 py-5 sm:px-6 lg:grid-cols-[300px_minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex flex-col gap-4">
        <PanelTitle>Chain and software</PanelTitle>
        <dl className="flex flex-col gap-3 text-[13px]">
          <Fact label="Chain id" value={software?.chainId ?? chainId} />
          <Fact label="Akash" value={software?.akash} />
          <Fact label="Cosmos SDK" value={software?.cosmosSdk} />
          <Fact label="CometBFT" value={software?.cometBft} />
        </dl>
      </div>
      <EndpointList title="Public RPC endpoints" urls={rpcUrls} />
      <EndpointList title="Public API endpoints" urls={apiUrls} />
    </Panel>
  );
}

function listPublicEndpoints() {
  const networkId = networkStore.selectedNetworkId;
  if (networkId === TESTNET_ID) return { rpcUrls: [], apiUrls: [] };

  return { rpcUrls: netConfig.getAllBaseRpcUrls(networkId), apiUrls: netConfig.getAllBaseAPIUrls(networkId) };
}

function Fact({ label, value = EMPTY_VALUE }: { label: string; value?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono text-xs">{value}</dd>
    </div>
  );
}

function EndpointList({ title, urls }: { title: string; urls: string[] }) {
  if (urls.length === 0) return null;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PanelTitle>{title}</PanelTitle>
      <ul aria-label={title} className="flex flex-col gap-2 font-mono text-xs text-muted-foreground">
        {urls.map(url => (
          <li key={url} className="break-all">
            {url}
          </li>
        ))}
      </ul>
    </div>
  );
}
