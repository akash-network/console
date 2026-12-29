import { describe, expect, it } from "vitest";

import { ingressLabelOf } from "./ingress-label";

const LEASE = { owner: "akash1owner", dseq: "123", gseq: 1, oseq: 1, provider: "akash1provider" };

describe(ingressLabelOf.name, () => {
  it("derives the label a provider derives for the same lease and service", () => {
    expect(ingressLabelOf(LEASE, "web")).toBe("52kjd21loldbvd33rcvgeafdeo");
  });

  it.each([{ owner: "akash1other" }, { dseq: "124" }, { gseq: 2 }, { oseq: 2 }, { provider: "akash1elsewhere" }])(
    "derives another label for a lease with %o",
    difference => {
      expect(ingressLabelOf({ ...LEASE, ...difference }, "web")).not.toBe(ingressLabelOf(LEASE, "web"));
    }
  );

  it("derives another label for another service", () => {
    expect(ingressLabelOf(LEASE, "api")).not.toBe(ingressLabelOf(LEASE, "web"));
  });
});
