"use client";
import type { FC } from "react";
import { shortenAddress } from "@akashnetwork/ui/components";
import { format } from "date-fns";

import { useProvidersByAddresses } from "@src/queries/useProvidersQuery";
import type { DeploymentFailoverMove } from "@src/types/deployment-failover";
import { providerDisplayName } from "@src/utils/providerUtils";

export const DEPENDENCIES = { useProvidersByAddresses };

type Props = {
  moves: DeploymentFailoverMove[];
  dependencies?: typeof DEPENDENCIES;
};

export const FailoverMoveList: FC<Props> = ({ moves, dependencies: d = DEPENDENCIES }) => {
  const { data: providers } = d.useProvidersByAddresses(
    moves.flatMap(({ fromProvider, toProvider }) => (toProvider ? [fromProvider, toProvider] : [fromProvider]))
  );
  const nameOf = (address: string) => {
    const provider = providers.find(({ owner }) => owner === address);

    return provider ? providerDisplayName(provider) : shortenAddress(address);
  };

  return (
    <div className="space-y-2 border-t px-[18px] py-4 first:border-t-0">
      <h3 className="text-sm font-semibold leading-5">Moves</h3>
      <ol className="space-y-3 text-[13px]">
        {moves.map(move => (
          <li key={move.id} className="flex flex-wrap justify-between gap-x-4">
            <div className="min-w-0 space-y-0.5 [overflow-wrap:anywhere]">
              <p>{describeMove(move, nameOf)}</p>
              {move.domains
                .filter(({ state }) => state === "manual")
                .map(({ domain, toHost }) => (
                  <p key={domain} className="text-muted-foreground">
                    Point {domain} at {toHost ?? "the new provider"}
                  </p>
                ))}
            </div>
            <time dateTime={move.startedAt} className="shrink-0 text-muted-foreground">
              {format(new Date(move.startedAt), "MMM d, h:mm a")}
            </time>
          </li>
        ))}
      </ol>
    </div>
  );
};

const OUTCOMES: Record<NonNullable<DeploymentFailoverMove["outcome"]>, (from: string) => string> = {
  provider_back: from => `Stayed on ${from}, which came back`,
  leased_elsewhere: () => "Stopped, the deployment already had another provider",
  turned_off: () => "Stopped, failover was no longer available for this deployment",
  deployment_closed: () => "Stopped, the deployment was closed",
  no_provider: from => `Left ${from}, but no other provider could run it`,
  too_many_moves: () => "Not moved, it had already moved 3 times in a day",
  stores_data: from => `Not moved, its data is on ${from}`
};

function describeMove({ status, outcome, fromProvider, toProvider }: DeploymentFailoverMove, nameOf: (address: string) => string): string {
  const from = nameOf(fromProvider);
  if (status === "moving") return `Moving from ${from}`;
  if (outcome) return OUTCOMES[outcome](from);

  return toProvider ? `Moved from ${from} to ${nameOf(toProvider)}` : `Moved from ${from}`;
}
