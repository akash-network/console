import { describe, expect, it } from "vitest";

import type { AkashBlockChanges, AkashChangeBody, NormalizedGroup } from "@src/akash/akash-changes";
import { decFromInt } from "@src/akash/dec";
import type { DeploymentAggState } from "@src/akash/deployment-reducer";
import { applyBlockChanges } from "@src/akash/deployment-reducer";
import type { NetworkBlockDelta, NetworkContribution } from "@src/akash/network-delta";
import { addContribution, diffNetworkDelta, emptyContribution, isEmptyContribution, isEmptyNetworkDelta, snapshotNetworkState } from "@src/akash/network-delta";
import type { EscrowRules } from "@src/akash/settlement";

const OWNER = "akash1owner";
const PROVIDER = "akash1prov";
const KEY = { owner: OWNER, dseq: "42" };
const LEASE_KEY = { ...KEY, gseq: 1, oseq: 1, bseq: 0, provider: PROVIDER };
const BLOCK_TIME = new Date("2026-08-13T00:00:00Z");
const FRACTIONAL_SETTLEMENT: EscrowRules = {
  paymentOrderSettlementHeight: Number.POSITIVE_INFINITY,
  wholeUnitSettlementHeight: Number.POSITIVE_INFINITY,
  sameBlockPayoutHeight: Number.POSITIVE_INFINITY,
  usdcForcedCloseHeight: null
};

describe("networkDelta", () => {
  it("counts a created lease with its own group's resource totals, its price and its scheduled expiry", () => {
    const { states, fold } = setup();
    fold(block(100, [create({ groups: twoGroups() }), bidCreated("10")]));

    const delta = fold(block(110, [leaseCreated()]));

    const leaseShare = contribution({ leaseCount: 1, cpuUnits: 2000, memoryBytes: 2048, ephemeralStorageBytes: 200, persistentStorageBytes: 100, uakt: 10 });
    expect(delta).toEqual<NetworkBlockDelta>({
      height: 110,
      leasesCreated: 1,
      activeLeaseDelta: 1,
      cpuUnitsDelta: 1000 * 2,
      gpuUnitsDelta: 0 * 2,
      memoryBytesDelta: 1024 * 2,
      ephemeralStorageBytesDelta: 100 * 2,
      persistentStorageBytesDelta: 50 * 2,
      rateDeltaByDenom: new Map([["uakt", decFromInt(10)]]),
      expiryAdjustments: new Map([[500110n, leaseShare]])
    });
    expect(states.size).toBe(1);
  });

  it("removes a closed lease's resources, price and scheduled expiry", () => {
    const { fold } = setup();
    fold(block(100, [create({}), bidCreated("10")]));
    fold(block(110, [leaseCreated()]));

    const delta = fold(block(120, [{ kind: "leaseClosed", key: LEASE_KEY }]));

    expect(delta.leasesCreated).toBe(0);
    expect(delta.activeLeaseDelta).toBe(-1);
    expect(delta.cpuUnitsDelta).toBe(-2000);
    expect(delta.rateDeltaByDenom).toEqual(new Map([["uakt", decFromInt(-10)]]));
    expect(delta.expiryAdjustments).toEqual(new Map([[500110n, contribution({ leaseCount: -1, cpuUnits: -2000, uakt: -10 })]]));
  });

  it("still counts the creation but nothing active when a lease opens and closes in one block", () => {
    const { fold } = setup();
    fold(block(100, [create({}), bidCreated("10")]));

    const delta = fold(block(110, [leaseCreated(), { kind: "leaseClosed", key: LEASE_KEY }]));

    expect(delta.leasesCreated).toBe(1);
    expect(delta.activeLeaseDelta).toBe(0);
    expect(delta.cpuUnitsDelta).toBe(0);
    expect(delta.rateDeltaByDenom).toEqual(new Map());
    expect(delta.expiryAdjustments).toEqual(new Map());
  });

  it("never counts a lease whose escrow cannot pay past its first block", () => {
    const { fold } = setup();
    fold(block(100, [create({ deposit: "0" }), bidCreated("10")]));

    const delta = fold(block(110, [leaseCreated()]));

    expect(delta.leasesCreated).toBe(1);
    expect(delta.activeLeaseDelta).toBe(0);
    expect(delta.expiryAdjustments).toEqual(new Map());
  });

  it("leaves the aggregates unchanged when a withdrawal keeps the predicted close", () => {
    const { fold } = setup();
    fold(block(100, [create({}), bidCreated("10")]));
    fold(block(110, [leaseCreated()]));

    const delta = fold(block(150, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]));

    expect(isEmptyNetworkDelta(delta)).toBe(true);
  });

  it("moves the scheduled expiry when a deposit extends the predicted close", () => {
    const { fold } = setup();
    fold(block(100, [create({}), bidCreated("10")]));
    fold(block(110, [leaseCreated()]));

    const delta = fold(block(130, [{ kind: "deploymentDeposited", key: KEY, amount: "1000", depositor: null }]));

    expect(isEmptyNetworkDelta(delta)).toBe(false);
    expect(delta.activeLeaseDelta).toBe(0);
    expect(delta.rateDeltaByDenom).toEqual(new Map());
    expect(delta.expiryAdjustments).toEqual(
      new Map([
        [500110n, contribution({ leaseCount: -1, cpuUnits: -2000, uakt: -10 })],
        [500210n, contribution({ leaseCount: 1, cpuUnits: 2000, uakt: 10 })]
      ])
    );
  });

  it("has no price to add for a lease bid at zero", () => {
    const { fold } = setup();
    fold(block(100, [create({}), bidCreated("0")]));

    const delta = fold(block(110, [leaseCreated()]));

    expect(delta.rateDeltaByDenom).toEqual(new Map());
  });

  it("subtracts every field of a contribution", () => {
    const target = { ...fullContribution(), rateByDenom: new Map([["uakt", decFromInt(10)]]) };

    addContribution(target, fullContribution(), -1);

    expect(target).toEqual(emptyContribution());
  });

  it.each(["leaseCount", "cpuUnits", "gpuUnits", "memoryBytes", "ephemeralStorageBytes", "persistentStorageBytes"] as const)(
    "treats a contribution with a nonzero %s as not empty",
    field => {
      expect(isEmptyContribution({ ...emptyContribution(), [field]: 1 })).toBe(false);
    }
  );

  it("treats a contribution with only a rate as not empty, and an all-zero one as empty", () => {
    expect(isEmptyContribution({ ...emptyContribution(), rateByDenom: new Map([["uakt", 1n]]) })).toBe(false);
    expect(isEmptyContribution(emptyContribution())).toBe(true);
  });

  it("drops a lease touched at the height its escrow runs out, cancelling its scheduled expiry there", () => {
    const { fold } = setup();
    fold(block(100, [create({ deposit: "50" }), bidCreated("10")]));
    fold(block(110, [leaseCreated()]));

    const delta = fold(block(115, [{ kind: "deploymentDeposited", key: KEY, amount: "0", depositor: null }]));

    expect(delta.activeLeaseDelta).toBe(-1);
    expect(delta.rateDeltaByDenom).toEqual(new Map([["uakt", decFromInt(-10)]]));
    expect(delta.expiryAdjustments).toEqual(new Map([[115n, contribution({ leaseCount: -1, cpuUnits: -2000, uakt: -10 })]]));
  });

  it("produces an empty delta when the chain's close events move an earlier overdraw close", () => {
    const { fold } = setup();
    fold(block(100, [create({ deposit: "1000" }), bidCreated("10")]));
    fold(block(110, [leaseCreated()]));
    fold(block(300, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]));

    const delta = fold(
      block(409, [
        { kind: "deploymentClosedEvent", key: KEY },
        { kind: "leaseClosedEvent", key: KEY, gseq: 1, oseq: 1, bseq: 0, provider: PROVIDER }
      ])
    );

    expect(isEmptyNetworkDelta(delta)).toBe(true);
  });

  it("keeps the prices of concurrent deployments separate per denom", () => {
    const { fold } = setup();
    const usdcKey = { owner: OWNER, dseq: "43" };
    const usdcLeaseKey = { ...usdcKey, gseq: 1, oseq: 1, bseq: 0, provider: PROVIDER };
    fold(
      block(100, [
        create({}),
        bidCreated("10"),
        { ...create({ denom: "ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1" }), key: usdcKey },
        { kind: "bidCreated", key: usdcLeaseKey, price: "5", priceDenom: "uusdc" }
      ])
    );

    const delta = fold(block(110, [leaseCreated(), { kind: "leaseCreated", key: usdcLeaseKey }]));

    expect(delta.rateDeltaByDenom).toEqual(
      new Map([
        ["uakt", decFromInt(10)],
        ["uusdc", decFromInt(5)]
      ])
    );
  });

  it("produces an empty delta for a provider-only block", () => {
    const { states } = setup();

    const before = snapshotNetworkState(states, block(100, [{ kind: "providerDeleted", owner: OWNER }]));
    applyBlockChanges(states, block(100, [{ kind: "providerDeleted", owner: OWNER }]), FRACTIONAL_SETTLEMENT);
    const delta = diffNetworkDelta(before, states, block(100, []));

    expect(before.size).toBe(0);
    expect(isEmptyNetworkDelta(delta)).toBe(true);
  });

  it("produces an empty delta when the watermark skips a replayed block", () => {
    const { fold } = setup();
    fold(block(100, [create({}), bidCreated("10")]));
    fold(block(110, [leaseCreated()]));

    const delta = fold(block(110, [leaseCreated()]));

    expect(isEmptyNetworkDelta(delta)).toBe(true);
  });

  function setup() {
    const states = new Map<string, DeploymentAggState>();
    const fold = (blockChanges: AkashBlockChanges): NetworkBlockDelta => {
      const before = snapshotNetworkState(states, blockChanges);
      applyBlockChanges(states, blockChanges, FRACTIONAL_SETTLEMENT);
      return diffNetworkDelta(before, states, blockChanges);
    };
    return { states, fold };
  }

  function fullContribution(): NetworkContribution {
    return {
      leaseCount: 1,
      cpuUnits: 2,
      gpuUnits: 3,
      memoryBytes: 4,
      ephemeralStorageBytes: 5,
      persistentStorageBytes: 6,
      rateByDenom: new Map([["uakt", decFromInt(10)]])
    };
  }

  function contribution(input: {
    leaseCount: number;
    cpuUnits: number;
    memoryBytes?: number;
    ephemeralStorageBytes?: number;
    persistentStorageBytes?: number;
    uakt: number;
  }): NetworkContribution {
    return {
      leaseCount: input.leaseCount,
      cpuUnits: input.cpuUnits,
      gpuUnits: 0,
      memoryBytes: input.memoryBytes ?? 0,
      ephemeralStorageBytes: input.ephemeralStorageBytes ?? 0,
      persistentStorageBytes: input.persistentStorageBytes ?? 0,
      rateByDenom: new Map([["uakt", decFromInt(input.uakt)]])
    };
  }

  function block(height: number, bodies: AkashChangeBody[]): AkashBlockChanges {
    return {
      height,
      datetime: BLOCK_TIME,
      changes: bodies.map((body, index) => ({ ...body, txIndex: 0, msgIndex: index }))
    };
  }

  function create(input: { deposit?: string; denom?: string; groups?: NormalizedGroup[] }): AkashChangeBody {
    return {
      kind: "deploymentCreated",
      key: KEY,
      denom: input.denom ?? "uakt",
      deposit: input.deposit ?? "5000000",
      depositor: null,
      groups: input.groups ?? [group(1, { cpuUnits: 1000, count: 2 })]
    };
  }

  function bidCreated(price: string): AkashChangeBody {
    return { kind: "bidCreated", key: LEASE_KEY, price, priceDenom: "uakt" };
  }

  function leaseCreated(): AkashChangeBody {
    return { kind: "leaseCreated", key: LEASE_KEY };
  }

  function twoGroups(): NormalizedGroup[] {
    return [
      group(1, { cpuUnits: 1000, gpuUnits: 0, memoryBytes: 1024, ephemeralStorageBytes: 100, persistentStorageBytes: 50, count: 2 }),
      group(2, { cpuUnits: 500, gpuUnits: 1, memoryBytes: 2048, ephemeralStorageBytes: 200, persistentStorageBytes: 0, count: 3 })
    ];
  }

  function group(gseq: number, resource: Partial<NormalizedGroup["resources"][number]>): NormalizedGroup {
    return {
      gseq,
      resources: [
        {
          count: 1,
          cpuUnits: 0,
          gpuUnits: 0,
          gpuVendor: null,
          gpuModel: null,
          memoryBytes: 0,
          ephemeralStorageBytes: 0,
          persistentStorageBytes: 0,
          price: "1",
          priceDenom: "uakt",
          ...resource
        }
      ]
    };
  }
});
