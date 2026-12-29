import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DeploymentFailoverMove } from "@src/types/deployment-failover";
import type { DEPENDENCIES } from "./FailoverMoveList";
import { FailoverMoveList } from "./FailoverMoveList";

import { render, screen } from "@testing-library/react";
import { buildDeploymentFailoverMove } from "@tests/seeders/deploymentFailover";
import { buildProvider } from "@tests/seeders/provider";

const OLD = "akash1old000000000000000000000000000000old";
const NEW = "akash1new000000000000000000000000000000new";

describe(FailoverMoveList.name, () => {
  it.each<{ move: Partial<DeploymentFailoverMove>; text: string }>([
    { move: { status: "moving" }, text: "Moving from old.example.net" },
    { move: { status: "moved", toProvider: NEW }, text: "Moved from old.example.net to new.example.net" },
    { move: { status: "moved" }, text: "Moved from old.example.net" },
    { move: { status: "cancelled", outcome: "provider_back" }, text: "Stayed on old.example.net, which came back" },
    { move: { status: "cancelled", outcome: "leased_elsewhere" }, text: "Stopped, the deployment already had another provider" },
    { move: { status: "cancelled", outcome: "turned_off" }, text: "Stopped, failover was no longer available for this deployment" },
    { move: { status: "cancelled", outcome: "deployment_closed" }, text: "Stopped, the deployment was closed" },
    { move: { status: "failed", outcome: "no_provider" }, text: "Left old.example.net, but no other provider could run it" },
    { move: { status: "failed", outcome: "too_many_moves" }, text: "Not moved, it had already moved 3 times in a day" },
    { move: { status: "failed", outcome: "stores_data" }, text: "Not moved, its data is on old.example.net" }
  ])("reads: $text", ({ move, text }) => {
    setup({ moves: [move] });

    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("looks up both providers and shortens the address of one it doesn't know", () => {
    const { useProvidersByAddresses } = setup({ moves: [{ status: "moved", toProvider: NEW }], unknownProvider: NEW });

    expect(useProvidersByAddresses).toHaveBeenCalledWith([OLD, NEW]);
    expect(screen.getByText("Moved from old.example.net to akash1ne...00new")).toBeInTheDocument();
  });

  it("names the domains left to the owner and where to point them", () => {
    setup({
      moves: [
        {
          status: "moved",
          toProvider: NEW,
          domains: [
            { domain: "a.example.com", toHost: "x.new.net", state: "updated" },
            { domain: "b.example.com", toHost: "x.new.net", state: "manual" },
            { domain: "c.example.com", toHost: null, state: "manual" }
          ]
        }
      ]
    });

    expect(screen.getByText("Point b.example.com at x.new.net")).toBeInTheDocument();
    expect(screen.getByText("Point c.example.com at the new provider")).toBeInTheDocument();
    expect(screen.queryByText(/a\.example\.com/)).not.toBeInTheDocument();
  });

  function setup(input: { moves: Partial<DeploymentFailoverMove>[]; unknownProvider?: string }) {
    const providers = [
      buildProvider({ owner: OLD, organization: "", hostUri: "https://old.example.net:8443" }),
      buildProvider({ owner: NEW, organization: "", hostUri: "https://new.example.net:8443" })
    ].filter(({ owner }) => owner !== input.unknownProvider);
    const useProvidersByAddresses = vi.fn<typeof DEPENDENCIES.useProvidersByAddresses>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useProvidersByAddresses>>(), { data: providers })
    );

    render(
      <FailoverMoveList
        moves={input.moves.map(move => buildDeploymentFailoverMove({ fromProvider: OLD, ...move }))}
        dependencies={{ useProvidersByAddresses }}
      />
    );

    return { useProvidersByAddresses };
  }
});
