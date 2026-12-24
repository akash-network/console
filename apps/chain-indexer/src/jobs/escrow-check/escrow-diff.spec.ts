import { describe, expect, it } from "vitest";

import type { EscrowAccount, EscrowPayment } from "@src/jobs/escrow-check/escrow-diff";
import { deploymentKey, diffEscrow } from "@src/jobs/escrow-check/escrow-diff";

describe(diffEscrow.name, () => {
  it("finds nothing when the chain and the index hold the same open deployments and leases", () => {
    const state = { accounts: [account({ dseq: "1" }), account({ dseq: "2" })], payments: [payment({ dseq: "1" }), payment({ dseq: "1", gseq: 2 })] };

    expect(diffEscrow(state, structuredClone(state))).toEqual([]);
  });

  it("reports the funds of both sides when a deployment's escrow funds differ", () => {
    const differences = diffEscrow({ accounts: [account({ funds: 500n })], payments: [] }, { accounts: [account({ funds: 499n })], payments: [] });

    expect(differences).toEqual([{ kind: "funds_differ", owner: "akash1owner", dseq: "1", chain: 500n, index: 499n }]);
  });

  it("reports a deployment open on one side only", () => {
    const differences = diffEscrow(
      { accounts: [account({ dseq: "1" }), account({ dseq: "2" })], payments: [] },
      { accounts: [account({ dseq: "2" }), account({ owner: "akash1other", dseq: "1" })], payments: [] }
    );

    expect(differences).toEqual([
      { kind: "deployment_open_only_on_chain", owner: "akash1owner", dseq: "1" },
      { kind: "deployment_open_only_in_index", owner: "akash1other", dseq: "1" }
    ]);
  });

  it.each([
    ["withdrawn amount", { withdrawn: 7n }],
    ["balance", { balance: 7n }]
  ])("reports the payment of both sides when a lease's %s differs", (_, indexed) => {
    const differences = diffEscrow({ accounts: [], payments: [payment({})] }, { accounts: [], payments: [payment(indexed)] });

    expect(differences).toEqual([
      {
        kind: "payment_differs",
        owner: "akash1owner",
        dseq: "1",
        gseq: 1,
        oseq: 1,
        bseq: 0,
        provider: "akash1provider",
        chain: { withdrawn: 100n, balance: 5n },
        index: { withdrawn: 100n, balance: 5n, ...indexed }
      }
    ]);
  });

  it.each([
    ["deployment", { dseq: "2" }],
    ["group", { gseq: 2 }],
    ["order", { oseq: 2 }],
    ["bid", { bseq: 1 }],
    ["provider", { provider: "akash1other" }]
  ])("tells leases apart by their %s", (_, otherLease) => {
    const differences = diffEscrow({ accounts: [], payments: [payment({})] }, { accounts: [], payments: [payment(otherLease)] });

    expect(differences.map(difference => difference.kind)).toEqual(["lease_open_only_on_chain", "lease_open_only_in_index"]);
    expect(differences[1]).toMatchObject(otherLease);
  });

  it("names a deployment by its owner and dseq", () => {
    expect(deploymentKey({ owner: "akash1owner", dseq: "42" })).toBe("akash1owner/42");
  });

  function account(overrides: Partial<EscrowAccount>): EscrowAccount {
    return { owner: "akash1owner", dseq: "1", funds: 1_000n, ...overrides };
  }

  function payment(overrides: Partial<EscrowPayment>): EscrowPayment {
    return { owner: "akash1owner", dseq: "1", gseq: 1, oseq: 1, bseq: 0, provider: "akash1provider", withdrawn: 100n, balance: 5n, ...overrides };
  }
});
