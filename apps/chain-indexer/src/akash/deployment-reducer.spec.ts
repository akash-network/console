import { describe, expect, it } from "vitest";

import type { AkashBlockChanges, AkashChangeBody, NormalizedGroup } from "@src/akash/akash-changes";
import { decFromInt, decFromString } from "@src/akash/dec";
import type { DeploymentAggState } from "@src/akash/deployment-reducer";
import { applyBlockChanges, stateKey } from "@src/akash/deployment-reducer";
import type { EscrowRules } from "@src/akash/settlement";

const OWNER = "akash1owner";
const PROVIDER = "akash1prov";
const KEY = { owner: OWNER, dseq: "42" };
const LEASE_KEY = { ...KEY, gseq: 1, oseq: 1, bseq: 0, provider: PROVIDER };
const BLOCK_TIME = new Date("2026-08-13T00:00:00Z");
const CHAIN_CLOSE_TIME = new Date("2026-08-13T00:10:54Z");
const FRACTIONAL_SETTLEMENT: EscrowRules = {
  paymentOrderSettlementHeight: Number.POSITIVE_INFINITY,
  wholeUnitSettlementHeight: Number.POSITIVE_INFINITY,
  sameBlockPayoutHeight: Number.POSITIVE_INFINITY,
  usdcForcedCloseHeight: null
};
const WHOLE_UNIT_SETTLEMENT: EscrowRules = {
  paymentOrderSettlementHeight: 0,
  wholeUnitSettlementHeight: 0,
  sameBlockPayoutHeight: 0,
  usdcForcedCloseHeight: null
};
const NO_SAME_BLOCK_PAYOUT_FROM_100_UNTIL_200: EscrowRules = {
  paymentOrderSettlementHeight: 100,
  wholeUnitSettlementHeight: 100,
  sameBlockPayoutHeight: 200,
  usdcForcedCloseHeight: null
};
const PAYMENT_LEFT_OPEN_FROM_150_UNTIL_200: EscrowRules = {
  paymentOrderSettlementHeight: 100,
  wholeUnitSettlementHeight: 150,
  sameBlockPayoutHeight: 200,
  usdcForcedCloseHeight: null
};
const OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300: EscrowRules = {
  paymentOrderSettlementHeight: 100,
  wholeUnitSettlementHeight: 300,
  sameBlockPayoutHeight: 900,
  usdcForcedCloseHeight: null
};
const USDC_FORCED_CLOSE_AT_500: EscrowRules = {
  paymentOrderSettlementHeight: 100,
  wholeUnitSettlementHeight: 500,
  sameBlockPayoutHeight: 900,
  usdcForcedCloseHeight: 500
};
const AXL_USDC = "ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1";

describe("applyBlockChanges", () => {
  it("creates a deployment whose totals are the sum of its group resources", () => {
    const { states } = setup();

    applyBlockChanges(states, block(100, [create({ groups: twoGroups() })]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    expect(state.deposit).toBe(5000000n);
    expect(state.balance).toBe(decFromInt(5000000));
    expect(state.denom).toBe("uakt");
    expect(state.cpuUnits).toBe(1000 * 2 + 500 * 3);
    expect(state.gpuUnits).toBe(0 * 2 + 1 * 3);
    expect(state.memoryBytes).toBe(1024 * 2 + 2048 * 3);
    expect(state.ephemeralStorageBytes).toBe(100 * 2 + 200 * 3);
    expect(state.persistentStorageBytes).toBe(50 * 2 + 0 * 3);
    expect(state.groups).toHaveLength(2);
    expect(state.events).toEqual([{ height: 100, ordinal: 0, txIndex: 0, msgIndex: 0, type: "created", details: { deposit: "5000000", denom: "uakt" } }]);
  });

  it("maps an ibc funding denom and warns on an unknown one instead of throwing", () => {
    const { states } = setup();

    const warnings = applyBlockChanges(
      states,
      block(100, [
        create({ denom: "ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1" }),
        { ...create({ denom: "ibc/deadbeef" }), key: { owner: OWNER, dseq: "43" } }
      ]),
      FRACTIONAL_SETTLEMENT
    );

    expect(get(states).denom).toBe("uusdc");
    expect(states.get(`${OWNER}/43`)?.denom).toBe("ibc/deadbeef");
    expect(warnings).toEqual([{ code: "AKASH_UNKNOWN_DENOM", kind: "deploymentCreated", owner: OWNER, dseq: "43", height: 100 }]);
  });

  it("runs the full lifecycle: create, bid, lease, withdraw, close", () => {
    const { states } = setup();

    applyBlockChanges(states, block(100, [create({}), bidCreated("10")]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(150, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(200, [{ kind: "deploymentClosed", key: KEY }]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    const lease = state.leases[0];
    expect(lease.price).toBe(decFromInt(10));
    expect(lease.cpuUnits).toBe(2000);
    expect(lease.withdrawn).toBe(decFromInt(90 * 10));
    expect(lease.closedHeight).toBe(200);
    expect(lease.closedAt).toBe(BLOCK_TIME);
    expect(state.withdrawn).toBe(decFromInt(900));
    expect(state.balance).toBe(decFromInt(5000000 - 900));
    expect(state.lastWithdrawHeight).toBe(200);
    expect(state.closedHeight).toBe(200);
    expect(state.closeReason).toBe("close_message");
    expect(state.bids[0].state).toBe("closed");
    expect(state.events.map(event => event.type)).toEqual(["created", "bid_created", "lease_created", "lease_withdrawn", "closed"]);
  });

  it("computes the lease predicted close height from the bid price and re-predicts on deposit", () => {
    const { states } = setup();

    applyBlockChanges(states, block(100, [create({ deposit: "1000" }), bidCreated("10")]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);

    expect(get(states).leases[0].predictedClosedHeight).toBe(110n + 100n);

    applyBlockChanges(states, block(120, [{ kind: "deploymentDeposited", key: KEY, amount: "1000", depositor: "akash1grantee" }]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    expect(state.deposit).toBe(2000n);
    expect(state.balance).toBe(decFromInt(2000));
    expect(state.leases[0].predictedClosedHeight).toBe(110n + 200n);
    expect(state.events.at(-1)).toMatchObject({ type: "deposited", details: { amount: "1000", denom: "uakt", depositor: "akash1grantee" } });
  });

  it("closes everything with reason overdrawn when a settlement exhausts the balance", () => {
    const { states } = setup();

    applyBlockChanges(states, block(100, [create({ deposit: "1000" }), bidCreated("10")]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(300, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    expect(state.balance).toBe(0n);
    expect(state.withdrawn).toBe(decFromInt(1000));
    expect(state.closedHeight).toBe(300);
    expect(state.closeReason).toBe("overdrawn");
    expect(state.leases[0].closedHeight).toBe(300);
    expect(state.leases[0].withdrawn).toBe(decFromInt(1000));
    expect(state.bids[0].state).toBe("closed");
    expect(state.events.map(event => event.type)).toEqual(["created", "bid_created", "lease_created", "closed", "lease_withdrawn"]);
  });

  it("keeps the deployment open when leases close and re-predicts the remaining ones", () => {
    const { states } = setup();
    const secondLease = { ...LEASE_KEY, gseq: 2 };

    applyBlockChanges(
      states,
      block(100, [create({ groups: twoGroups() }), bidCreated("10"), { ...bidCreated("30"), key: secondLease }]),
      FRACTIONAL_SETTLEMENT
    );
    applyBlockChanges(states, block(110, [leaseCreated(), { kind: "leaseCreated", key: secondLease }]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(120, [{ kind: "leaseClosed", key: secondLease }]), FRACTIONAL_SETTLEMENT);

    let state = get(states);
    expect(state.closedHeight).toBeNull();
    expect(state.leases.find(lease => lease.gseq === 2)).toMatchObject({ closedHeight: 120, withdrawn: decFromInt(300), balance: 0n });
    expect(state.balance).toBe(decFromInt(5000000 - 400));
    expect(state.leases[0].predictedClosedHeight).toBe(120n + 499960n);

    applyBlockChanges(states, block(130, [{ kind: "leaseClosed", key: LEASE_KEY }]), FRACTIONAL_SETTLEMENT);

    state = get(states);
    expect(state.closedHeight).toBeNull();
    expect(state.leases[0].closedHeight).toBe(130);
    expect(state.withdrawn).toBe(decFromInt(300 + 200));
  });

  it("leaves a lease closed earlier as it is when the deployment closes", () => {
    const { states } = setup();
    const secondLease = { ...LEASE_KEY, gseq: 2 };
    const leaseCloseTime = new Date("2026-08-13T00:02:00Z");

    applyBlockChanges(
      states,
      block(100, [create({ groups: twoGroups() }), bidCreated("10"), { ...bidCreated("30"), key: secondLease }]),
      FRACTIONAL_SETTLEMENT
    );
    applyBlockChanges(states, block(110, [leaseCreated(), { kind: "leaseCreated", key: secondLease }]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(120, [{ kind: "leaseClosed", key: secondLease }], leaseCloseTime), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(130, [{ kind: "deploymentClosed", key: KEY }]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    expect(state.leases.map(lease => ({ gseq: lease.gseq, closedHeight: lease.closedHeight, closedAt: lease.closedAt, withdrawn: lease.withdrawn }))).toEqual([
      { gseq: 1, closedHeight: 130, closedAt: BLOCK_TIME, withdrawn: decFromInt(200) },
      { gseq: 2, closedHeight: 120, closedAt: leaseCloseTime, withdrawn: decFromInt(300) }
    ]);
  });

  it.each<[string, AkashChangeBody]>([
    ["its close message", { kind: "leaseClosed", key: LEASE_KEY }],
    ["the deployment's close message", { kind: "deploymentClosed", key: KEY }]
  ])("pays a lease closed by %s whole units and leaves the fraction in its balance", (_, closeChange) => {
    const { states } = setup();

    applyBlockChanges(states, block(100, [create({ deposit: "500000" }), bidCreated("2.349334")]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(122, [closeChange]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    expect(state.leases[0].withdrawn).toBe(decFromInt(28));
    expect(state.leases[0].balance).toBe(decFromString("0.192008"));
    expect(state.withdrawn).toBe(decFromInt(28));
    expect(state.balance).toBe(decFromString("499971.807992"));
  });

  it("leaves each lease its fraction when an overdraw closes them", () => {
    const { states } = setup();
    const secondLease = { ...LEASE_KEY, gseq: 2 };

    applyBlockChanges(
      states,
      block(100, [create({ deposit: "100", groups: twoGroups() }), bidCreated("3"), { ...bidCreated("4"), key: secondLease }]),
      FRACTIONAL_SETTLEMENT
    );
    applyBlockChanges(states, block(110, [leaseCreated(), { kind: "leaseCreated", key: secondLease }]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(200, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    expect(state.closeReason).toBe("overdrawn");
    expect(state.leases.map(lease => ({ gseq: lease.gseq, withdrawn: lease.withdrawn, balance: lease.balance }))).toEqual([
      { gseq: 1, withdrawn: decFromInt(42), balance: decFromString("0.857142857142857143") },
      { gseq: 2, withdrawn: decFromInt(57), balance: decFromString("0.142857142857142857") }
    ]);
    expect(state.balance).toBe(0n);
  });

  it("pays out the whole units each settlement owes once the chain settles in whole units", () => {
    const { states } = setup();

    applyBlockChanges(states, block(100, [create({ deposit: "500000" }), bidCreated("1.5")]), WHOLE_UNIT_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), WHOLE_UNIT_SETTLEMENT);
    applyBlockChanges(states, block(113, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), WHOLE_UNIT_SETTLEMENT);
    applyBlockChanges(states, block(116, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), WHOLE_UNIT_SETTLEMENT);
    applyBlockChanges(states, block(119, [{ kind: "leaseClosed", key: LEASE_KEY }]), WHOLE_UNIT_SETTLEMENT);

    const state = get(states);
    expect(state.leases[0].withdrawn).toBe(decFromInt(4 + 4 + 4));
    expect(state.leases[0].balance).toBe(0n);
    expect(state.balance).toBe(decFromInt(500000 - 12));
  });

  it.each([
    ["created in that order", [1, 2]],
    ["created in the opposite order", [2, 1]]
  ])("hands a short balance to leases %s by their escrow payment keys", (_, creationOrder) => {
    const { states } = setup();
    const leaseKeys = creationOrder.map(gseq => ({ ...LEASE_KEY, gseq }));
    const priceByGroup = new Map([
      [1, "10"],
      [2, "30"]
    ]);

    applyBlockChanges(
      states,
      block(100, [
        create({ deposit: "100", groups: twoGroups() }),
        ...leaseKeys.map(key => ({ kind: "bidCreated" as const, key, price: priceByGroup.get(key.gseq) ?? "0", priceDenom: "uakt" }))
      ]),
      WHOLE_UNIT_SETTLEMENT
    );
    applyBlockChanges(
      states,
      block(
        110,
        leaseKeys.map(key => ({ kind: "leaseCreated" as const, key }))
      ),
      WHOLE_UNIT_SETTLEMENT
    );
    applyBlockChanges(states, block(113, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), WHOLE_UNIT_SETTLEMENT);

    const state = get(states);
    expect(state.closeReason).toBe("overdrawn");
    expect(new Map(state.leases.map(lease => [lease.gseq, lease.withdrawn]))).toEqual(
      new Map([
        [1, decFromInt(30)],
        [2, decFromInt(70)]
      ])
    );
    expect(state.balance).toBe(0n);
  });

  it("takes an open lease's accrual from the deployment without paying it when another lease is created", () => {
    const { states } = setup();
    const secondLease = { ...LEASE_KEY, gseq: 2 };

    applyBlockChanges(
      states,
      block(100, [create({ deposit: "5000000", groups: twoGroups() }), bidCreated("1.688177"), { ...bidCreated("1.688177"), key: secondLease }]),
      WHOLE_UNIT_SETTLEMENT
    );
    applyBlockChanges(states, block(110, [leaseCreated()]), WHOLE_UNIT_SETTLEMENT);
    applyBlockChanges(states, block(111, [{ kind: "leaseCreated", key: secondLease }]), WHOLE_UNIT_SETTLEMENT);
    applyBlockChanges(states, block(113, [{ kind: "deploymentClosed", key: KEY }]), WHOLE_UNIT_SETTLEMENT);

    const state = get(states);
    expect(state.leases.map(lease => ({ gseq: lease.gseq, withdrawn: lease.withdrawn }))).toEqual([
      { gseq: 1, withdrawn: decFromInt(3) },
      { gseq: 2, withdrawn: decFromInt(3) }
    ]);
    expect(state.balance).toBe(decFromInt(5000000 - 7));
  });

  it.each([
    ["covers it exactly", "50"],
    ["covers more than it", "500"]
  ])("pays a lease what an overdraw left it owed from a later deposit that %s", (_, depositAmount) => {
    const { states } = setup();

    applyBlockChanges(states, block(100, [create({ deposit: "100" }), bidCreated("30")]), WHOLE_UNIT_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), WHOLE_UNIT_SETTLEMENT);
    applyBlockChanges(states, block(115, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), WHOLE_UNIT_SETTLEMENT);

    expect(get(states)).toMatchObject({ closeReason: "overdrawn", closedHeight: 115, withdrawn: decFromInt(100), balance: 0n });
    expect(get(states).leases[0]).toMatchObject({ withdrawn: decFromInt(100), unsettled: decFromInt(50) });

    applyBlockChanges(states, block(120, [{ kind: "deploymentDeposited", key: KEY, amount: depositAmount }]), WHOLE_UNIT_SETTLEMENT);

    const state = get(states);
    expect(state.leases[0]).toMatchObject({ withdrawn: decFromInt(150), unsettled: 0n, balance: 0n, closedHeight: 115 });
    expect(state.withdrawn).toBe(decFromInt(150));
    expect(state.deposit).toBe(100n + BigInt(depositAmount));
    expect(state.balance).toBe(decFromInt(Number(depositAmount) - 50));
    expect(state.closedHeight).toBe(115);
  });

  it("pays a lease as much of what the overdraw left owed as a smaller later deposit covers", () => {
    const { states } = setup();

    applyBlockChanges(states, block(100, [create({ deposit: "100" }), bidCreated("30")]), WHOLE_UNIT_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), WHOLE_UNIT_SETTLEMENT);
    applyBlockChanges(states, block(115, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), WHOLE_UNIT_SETTLEMENT);
    applyBlockChanges(states, block(120, [{ kind: "deploymentDeposited", key: KEY, amount: "49" }]), WHOLE_UNIT_SETTLEMENT);

    const state = get(states);
    expect(state.leases[0]).toMatchObject({ withdrawn: decFromInt(149), unsettled: decFromInt(1), balance: 0n });
    expect(state.withdrawn).toBe(decFromInt(149));
    expect(state.balance).toBe(0n);
  });

  it.each([
    ["created in that order", [1, 2]],
    ["created in the opposite order", [2, 1]]
  ])("spends a later deposit that covers only part of what leases %s are owed by their escrow payment keys", (_, creationOrder) => {
    const { states } = setup();
    const leaseKeys = creationOrder.map(gseq => ({ ...LEASE_KEY, gseq }));
    const priceByGroup = new Map([
      [1, "60"],
      [2, "70"]
    ]);

    applyBlockChanges(
      states,
      block(100, [
        create({ deposit: "100", groups: twoGroups() }),
        ...leaseKeys.map(key => ({ kind: "bidCreated" as const, key, price: priceByGroup.get(key.gseq) ?? "0", priceDenom: "uakt" }))
      ]),
      WHOLE_UNIT_SETTLEMENT
    );
    applyBlockChanges(
      states,
      block(
        110,
        leaseKeys.map(key => ({ kind: "leaseCreated" as const, key }))
      ),
      WHOLE_UNIT_SETTLEMENT
    );
    applyBlockChanges(states, block(112, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), WHOLE_UNIT_SETTLEMENT);
    applyBlockChanges(states, block(120, [{ kind: "deploymentDeposited", key: KEY, amount: "50" }]), WHOLE_UNIT_SETTLEMENT);

    const state = get(states);
    expect(new Map(state.leases.map(lease => [lease.gseq, { withdrawn: lease.withdrawn, unsettled: lease.unsettled }]))).toEqual(
      new Map([
        [1, { withdrawn: decFromInt(120), unsettled: 0n }],
        [2, { withdrawn: decFromInt(30), unsettled: decFromInt(110) }]
      ])
    );
    expect(state.balance).toBe(0n);
  });

  it("pays every lease an overdraw left owed when one deposit covers them together", () => {
    const { states } = setup();
    const secondLease = { ...LEASE_KEY, gseq: 2 };

    applyBlockChanges(
      states,
      block(100, [create({ deposit: "100", groups: twoGroups() }), bidCreated("30"), { ...bidCreated("40"), key: secondLease }]),
      WHOLE_UNIT_SETTLEMENT
    );
    applyBlockChanges(states, block(110, [leaseCreated(), { kind: "leaseCreated", key: secondLease }]), WHOLE_UNIT_SETTLEMENT);
    applyBlockChanges(states, block(112, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), WHOLE_UNIT_SETTLEMENT);
    applyBlockChanges(states, block(120, [{ kind: "deploymentDeposited", key: KEY, amount: "40" }]), WHOLE_UNIT_SETTLEMENT);

    const state = get(states);
    expect(state.leases.map(lease => ({ gseq: lease.gseq, withdrawn: lease.withdrawn, unsettled: lease.unsettled }))).toEqual([
      { gseq: 1, withdrawn: decFromInt(60), unsettled: 0n },
      { gseq: 2, withdrawn: decFromInt(80), unsettled: 0n }
    ]);
    expect(state.balance).toBe(0n);
  });

  it.each([
    ["before v1.0.0, which saved the closed account and stranded the payment", 99, 0, 240],
    ["at the first height of v1.0.0", 100, 0, 240],
    ["at the last height before the keeper pays it again", 199, 0, 240],
    ["at the height the keeper pays it again", 200, 240, 0]
  ])("closes a deployment already settled in the block %s", (_, closeHeight, expectedWithdrawn, expectedLeaseBalance) => {
    const { states } = setupCloseInBlockThatSettled({ closeHeight, deposit: "5000", closing: { kind: "deploymentClosed", key: KEY } });

    const state = get(states);
    expect(state.closedHeight).toBe(closeHeight);
    expect(state.closeReason).toBe("close_message");
    expect(state.leases.map(lease => ({ gseq: lease.gseq, closedHeight: lease.closedHeight, withdrawn: lease.withdrawn, balance: lease.balance }))).toEqual([
      { gseq: 1, closedHeight: closeHeight, withdrawn: decFromInt(expectedWithdrawn), balance: decFromInt(expectedLeaseBalance) },
      { gseq: 2, closedHeight: closeHeight, withdrawn: decFromInt(240), balance: 0n }
    ]);
    expect(state.withdrawn).toBe(decFromInt(240 + expectedWithdrawn));
    expect(state.balance).toBe(decFromInt(5000 - 480));
  });

  it.each([
    ["pays the leases before v1.0.0 when the account keeps under one whole unit", 99, "480", 240, 0],
    ["strands the leases before v1.0.0 when the account keeps one whole unit", 99, "481", 0, 240],
    ["strands the leases from v1.0.0 when the account keeps under one whole unit", 100, "480", 0, 240]
  ])("a deployment close in a block that already settled the deployment %s", (_, closeHeight, deposit, expectedWithdrawn, expectedLeaseBalance) => {
    const { states } = setupCloseInBlockThatSettled({ closeHeight, deposit, closing: { kind: "deploymentClosed", key: KEY } });

    const state = get(states);
    expect(state.closeReason).toBe("close_message");
    expect(state.leases.map(lease => ({ gseq: lease.gseq, withdrawn: lease.withdrawn, balance: lease.balance }))).toEqual([
      { gseq: 1, withdrawn: decFromInt(expectedWithdrawn), balance: decFromInt(expectedLeaseBalance) },
      { gseq: 2, withdrawn: decFromInt(240), balance: 0n }
    ]);
  });

  it("strands the open leases before v1.0.0 when the chain's close event closes a deployment already settled in the block", () => {
    const { states } = setupCloseInBlockThatSettled({ closeHeight: 99, deposit: "5000", closing: { kind: "deploymentClosedEvent", key: KEY } });

    const state = get(states);
    expect(state.closedHeight).toBe(99);
    expect(state.closeReason).toBe("close_event");
    expect(state.leases.map(lease => ({ gseq: lease.gseq, closedHeight: lease.closedHeight, withdrawn: lease.withdrawn, balance: lease.balance }))).toEqual([
      { gseq: 1, closedHeight: 99, withdrawn: 0n, balance: decFromInt(240) },
      { gseq: 2, closedHeight: 99, withdrawn: decFromInt(240), balance: 0n }
    ]);
  });

  it.each([
    ["pays out before v1.0.0", 99, 240, 0],
    ["pays nothing from the first height of v1.0.0", 100, 0, 240],
    ["pays nothing while the keeper skips it", 150, 0, 240],
    ["pays out once the keeper pays it again", 200, 240, 0]
  ])("a withdrawal in a block that already settled the deployment %s", (_, withdrawHeight, expectedWithdrawn, expectedLeaseBalance) => {
    const { states } = setup();
    const secondLease = { ...LEASE_KEY, gseq: 2 };

    applyBlockChanges(
      states,
      block(10, [create({ deposit: "5000", groups: twoGroups() }), bidCreated("8"), { ...bidCreated("8"), key: secondLease }]),
      NO_SAME_BLOCK_PAYOUT_FROM_100_UNTIL_200
    );
    applyBlockChanges(
      states,
      block(withdrawHeight - 30, [leaseCreated(), { kind: "leaseCreated", key: secondLease }]),
      NO_SAME_BLOCK_PAYOUT_FROM_100_UNTIL_200
    );
    applyBlockChanges(
      states,
      block(withdrawHeight, [
        { kind: "leaseWithdrawn", key: secondLease },
        { kind: "leaseWithdrawn", key: LEASE_KEY }
      ]),
      NO_SAME_BLOCK_PAYOUT_FROM_100_UNTIL_200
    );

    const state = get(states);
    expect(state.leases.map(lease => ({ gseq: lease.gseq, withdrawn: lease.withdrawn, balance: lease.balance }))).toEqual([
      { gseq: 1, withdrawn: decFromInt(expectedWithdrawn), balance: decFromInt(expectedLeaseBalance) },
      { gseq: 2, withdrawn: decFromInt(240), balance: 0n }
    ]);
    expect(state.events.filter(event => event.type === "lease_withdrawn")).toHaveLength(2);
  });

  it.each([
    ["pays it before v1.0.0", 99, false, 240, 0],
    ["pays it one block before the keeper starts leaving payments open", 149, false, 240, 0],
    ["leaves its payment open at the first height the keeper does", 150, true, 0, 240],
    ["leaves its payment open at the last height the keeper does", 199, true, 0, 240],
    ["pays it at the height the keeper closes payments again", 200, false, 240, 0]
  ])("a lease closed in a block that already settled the deployment: %s", (_, closeHeight, expectedLeftOpen, expectedWithdrawn, expectedLeaseBalance) => {
    const { states } = setup();
    const secondLease = { ...LEASE_KEY, gseq: 2 };

    applyBlockChanges(
      states,
      block(10, [create({ deposit: "5000", groups: twoGroups() }), bidCreated("8"), { ...bidCreated("8"), key: secondLease }]),
      PAYMENT_LEFT_OPEN_FROM_150_UNTIL_200
    );
    applyBlockChanges(states, block(closeHeight - 30, [leaseCreated(), { kind: "leaseCreated", key: secondLease }]), PAYMENT_LEFT_OPEN_FROM_150_UNTIL_200);
    applyBlockChanges(
      states,
      block(closeHeight, [
        { kind: "bidClosed", key: secondLease },
        { kind: "bidClosed", key: LEASE_KEY }
      ]),
      PAYMENT_LEFT_OPEN_FROM_150_UNTIL_200
    );

    const state = get(states);
    expect(state.closedHeight).toBeNull();
    expect(state.leases.map(leasePayment)).toEqual([
      {
        gseq: 1,
        closedHeight: closeHeight,
        paymentLeftOpen: expectedLeftOpen,
        withdrawn: decFromInt(expectedWithdrawn),
        balance: decFromInt(expectedLeaseBalance)
      },
      { gseq: 2, closedHeight: closeHeight, paymentLeftOpen: false, withdrawn: decFromInt(240), balance: 0n }
    ]);
  });

  it("keeps a payment left open accruing and pays it when the deployment closes", () => {
    const { states } = setupPaymentLeftOpenAt150({ deposit: "5000" });

    applyBlockChanges(states, block(180, [{ kind: "deploymentClosed", key: KEY }]), PAYMENT_LEFT_OPEN_FROM_150_UNTIL_200);

    const state = get(states);
    expect(state.closeReason).toBe("close_message");
    expect(state.leases.map(leasePayment)).toEqual([
      { gseq: 1, closedHeight: 150, paymentLeftOpen: false, withdrawn: decFromInt(480), balance: 0n },
      { gseq: 2, closedHeight: 150, paymentLeftOpen: false, withdrawn: decFromInt(240), balance: 0n }
    ]);
    expect(state.withdrawn).toBe(decFromInt(720));
    expect(state.balance).toBe(decFromInt(5000 - 720));
  });

  it("leaves a payment left open unpaid when the deployment closes in the block that left it open", () => {
    const { states } = setupPaymentLeftOpenAt150({ deposit: "5000", sameBlockChanges: [{ kind: "deploymentClosed", key: KEY }] });

    const state = get(states);
    expect(state.closedHeight).toBe(150);
    expect(state.leases.map(leasePayment)[0]).toEqual({ gseq: 1, closedHeight: 150, paymentLeftOpen: true, withdrawn: 0n, balance: decFromInt(240) });
  });

  it("pays a payment left open what is left when the deployment overdraws, and keeps the lease's own close", () => {
    const { states } = setupPaymentLeftOpenAt150({ deposit: "600" });

    applyBlockChanges(states, block(190, [{ kind: "deploymentClosed", key: KEY }], CHAIN_CLOSE_TIME), PAYMENT_LEFT_OPEN_FROM_150_UNTIL_200);

    const state = get(states);
    expect(state.closedHeight).toBe(190);
    expect(state.closeReason).toBe("overdrawn");
    const [lease] = state.leases;
    expect(leasePayment(lease)).toEqual({ gseq: 1, closedHeight: 150, paymentLeftOpen: true, withdrawn: decFromInt(360), balance: 0n });
    expect(lease.closedAt).toEqual(BLOCK_TIME);
    expect(lease.closedBySettlement).toBe(false);
    expect(lease.unsettled).toBe(decFromInt(200));
    expect(state.balance).toBe(0n);
  });

  it("closes a payment left open without paying it once the keeper closes payments again", () => {
    const { states } = setupPaymentLeftOpenAt150({ deposit: "5000" });

    applyBlockChanges(states, block(199, [{ kind: "deploymentDeposited", key: KEY, amount: "10" }]), PAYMENT_LEFT_OPEN_FROM_150_UNTIL_200);
    expect(get(states).leases[0].paymentLeftOpen).toBe(true);

    applyBlockChanges(states, block(200, [{ kind: "deploymentDeposited", key: KEY, amount: "10" }]), PAYMENT_LEFT_OPEN_FROM_150_UNTIL_200);
    expect(get(states).leases[0].paymentLeftOpen).toBe(false);

    applyBlockChanges(states, block(260, [{ kind: "deploymentClosed", key: KEY }]), PAYMENT_LEFT_OPEN_FROM_150_UNTIL_200);

    const state = get(states);
    expect(leasePayment(state.leases[0])).toEqual({ gseq: 1, closedHeight: 150, paymentLeftOpen: false, withdrawn: 0n, balance: decFromInt(240) });
    expect(state.balance).toBe(decFromInt(5000 + 20 - 480));
  });

  it.each([
    ["closes it as overdrawn at the last height before the keeper discards the close", 99, 99],
    ["leaves it open at the first height the keeper discards the close", 100, null],
    ["leaves it open at the last height the keeper discards the close", 299, null],
    ["closes it as overdrawn at the height the keeper saves the close again", 300, 300]
  ])("a deployment close message whose settlement overdraws: %s", (_, closeHeight, expectedClosedHeight) => {
    const { states } = setupLeaseOwed640At({ height: closeHeight, deposit: "500" });

    applyBlockChanges(states, block(closeHeight, [{ kind: "deploymentClosed", key: KEY }]), OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300);

    const state = get(states);
    expect(state.closedHeight).toBe(expectedClosedHeight);
    expect(state.closeReason).toBe(expectedClosedHeight === null ? null : "overdrawn");
    expect(state.leases[0].withdrawn).toBe(expectedClosedHeight === null ? 0n : decFromInt(500));
  });

  it("leaves the account unsettled and the lease open when the keeper discards an overdrawing deployment close", () => {
    const { states } = setupLeaseOwed640At({ height: 200, deposit: "500" });

    applyBlockChanges(states, block(200, [{ kind: "deploymentClosed", key: KEY }]), OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300);

    const state = get(states);
    expect(state.balance).toBe(decFromInt(500));
    expect(state.withdrawn).toBe(0n);
    expect(state.lastWithdrawHeight).toBe(120);
    expect(state.events.map(event => event.type)).toEqual(["created", "bid_created", "lease_created"]);
    expect(leasePayment(state.leases[0])).toEqual({ gseq: 1, closedHeight: null, paymentLeftOpen: false, withdrawn: 0n, balance: 0n });
    expect(state.bids[0].state).toBe("active");
  });

  it("closes the deployment on a close message its balance covers while the keeper discards overdrawing closes", () => {
    const { states } = setupLeaseOwed640At({ height: 200, deposit: "640" });

    applyBlockChanges(states, block(200, [{ kind: "deploymentClosed", key: KEY }]), OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300);

    const state = get(states);
    expect(state.closedHeight).toBe(200);
    expect(state.closeReason).toBe("close_message");
    expect(state.leases[0].withdrawn).toBe(decFromInt(640));
    expect(state.balance).toBe(0n);
  });

  it("counts only the open payments when it decides whether a close overdraws", () => {
    const { states } = setup();
    const secondLease = { ...LEASE_KEY, gseq: 2 };

    applyBlockChanges(
      states,
      block(10, [create({ deposit: "1000", groups: twoGroups() }), bidCreated("8"), { ...bidCreated("8"), key: secondLease }]),
      OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300
    );
    applyBlockChanges(states, block(120, [leaseCreated(), { kind: "leaseCreated", key: secondLease }]), OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300);
    applyBlockChanges(states, block(130, [{ kind: "bidClosed", key: secondLease }]), OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300);
    applyBlockChanges(states, block(230, [{ kind: "deploymentClosed", key: KEY }]), OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300);

    const state = get(states);
    expect(state.closeReason).toBe("close_message");
    expect(state.leases.map(leasePayment)).toEqual([
      { gseq: 1, closedHeight: 230, paymentLeftOpen: false, withdrawn: decFromInt(880), balance: 0n },
      { gseq: 2, closedHeight: 130, paymentLeftOpen: false, withdrawn: decFromInt(80), balance: 0n }
    ]);
  });

  it("closes the deployment on the chain's close event also where the keeper discards an overdrawing close message", () => {
    const { states } = setupLeaseOwed640At({ height: 200, deposit: "500" });

    applyBlockChanges(states, block(200, [{ kind: "deploymentClosedEvent", key: KEY }]), OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300);

    expect(get(states).closedHeight).toBe(200);
  });

  it.each<[string, AkashChangeBody]>([
    ["a lease close message", { kind: "leaseClosed", key: LEASE_KEY }],
    ["a bid close message", { kind: "bidClosed", key: LEASE_KEY }],
    ["a lease close event", { kind: "leaseClosedEvent", key: KEY, gseq: 1, oseq: 1, bseq: null, provider: PROVIDER }]
  ])("closes the lease and leaves its payment open and unpaid when the keeper discards the overdrawing settlement of %s", (_, leaseClose) => {
    const { states } = setupLeaseOwed640At({ height: 200, deposit: "500" });

    applyBlockChanges(states, block(200, [leaseClose]), OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300);

    const state = get(states);
    expect(state.closedHeight).toBeNull();
    expect(state.balance).toBe(decFromInt(500));
    expect(state.lastWithdrawHeight).toBe(120);
    expect(leasePayment(state.leases[0])).toEqual({ gseq: 1, closedHeight: 200, paymentLeftOpen: true, withdrawn: 0n, balance: 0n });
    expect(state.leases[0].closedBySettlement).toBe(false);
  });

  it("pays a lease whose close the keeper discarded for every block since the last saved settlement once a deposit covers it", () => {
    const { states } = setupLeaseOwed640At({ height: 200, deposit: "500" });

    applyBlockChanges(states, block(200, [{ kind: "leaseClosed", key: LEASE_KEY }]), OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300);
    applyBlockChanges(states, block(210, [{ kind: "deploymentDeposited", key: KEY, amount: "2000" }]), OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300);
    applyBlockChanges(states, block(320, [{ kind: "deploymentClosed", key: KEY }]), OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300);

    const state = get(states);
    expect(state.closeReason).toBe("close_message");
    expect(leasePayment(state.leases[0])).toEqual({ gseq: 1, closedHeight: 200, paymentLeftOpen: false, withdrawn: decFromInt(1600), balance: 0n });
    expect(state.balance).toBe(decFromInt(900));
  });

  it("closes the deployment as overdrawn at a withdrawal after the keeper discarded its close", () => {
    const { states } = setupLeaseOwed640At({ height: 200, deposit: "500" });

    applyBlockChanges(states, block(200, [{ kind: "deploymentClosed", key: KEY }]), OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300);
    applyBlockChanges(states, block(250, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300);

    const state = get(states);
    expect(state.closedHeight).toBe(250);
    expect(state.closeReason).toBe("overdrawn");
    expect(state.leases[0].withdrawn).toBe(decFromInt(500));
  });

  it("counts a payment left open in the rate that predicts when the open leases run dry", () => {
    const { states } = setup();
    const secondLease = { ...LEASE_KEY, gseq: 2 };
    const thirdLease = { ...LEASE_KEY, gseq: 3 };
    const groups = [...twoGroups(), group(3, { cpuUnits: 100 })];

    applyBlockChanges(
      states,
      block(10, [create({ deposit: "5000", groups }), bidCreated("8"), { ...bidCreated("8"), key: secondLease }, { ...bidCreated("4"), key: thirdLease }]),
      PAYMENT_LEFT_OPEN_FROM_150_UNTIL_200
    );
    applyBlockChanges(
      states,
      block(120, [leaseCreated(), { kind: "leaseCreated", key: secondLease }, { kind: "leaseCreated", key: thirdLease }]),
      PAYMENT_LEFT_OPEN_FROM_150_UNTIL_200
    );
    applyBlockChanges(
      states,
      block(150, [
        { kind: "bidClosed", key: secondLease },
        { kind: "bidClosed", key: LEASE_KEY }
      ]),
      PAYMENT_LEFT_OPEN_FROM_150_UNTIL_200
    );

    const fundsAfterSettlement = 5000 - 30 * 20;
    const predictedAtLeaseCreation = BigInt(120 + Math.ceil(5000 / 20));
    const predictedBeforeDeposit = BigInt(150 + Math.ceil(fundsAfterSettlement / 12));
    expect(get(states).leases.map(lease => lease.predictedClosedHeight)).toEqual([predictedBeforeDeposit, predictedAtLeaseCreation, predictedBeforeDeposit]);

    applyBlockChanges(states, block(160, [{ kind: "deploymentDeposited", key: KEY, amount: "1200" }]), PAYMENT_LEFT_OPEN_FROM_150_UNTIL_200);

    const predictedAfterDeposit = BigInt(150 + Math.ceil((fundsAfterSettlement + 1200) / 12));
    expect(get(states).leases.map(lease => lease.predictedClosedHeight)).toEqual([predictedBeforeDeposit, predictedAtLeaseCreation, predictedAfterDeposit]);
  });

  it.each([
    ["takes the miscomputed debt out of funds that cover it", "50000", "43482.5"],
    ["empties funds the miscomputed debt exceeds", "5000", "0"]
  ])("closes an axlUSDC deployment at the forced-close height without settling or paying it, and %s", (_, deposit, expectedFunds) => {
    const { states } = setupLeaseWithdrawnAt200({ denom: AXL_USDC, deposit, rules: USDC_FORCED_CLOSE_AT_500 });

    applyBlockChanges(states, block(500, [{ kind: "deploymentClosedEvent", key: KEY }, leaseClosedEvent({})], CHAIN_CLOSE_TIME), USDC_FORCED_CLOSE_AT_500);

    const state = get(states);
    expect(state).toMatchObject({ closedHeight: 500, closedAt: CHAIN_CLOSE_TIME, closeReason: "close_event", lastWithdrawHeight: 200 });
    expect(state.balance).toBe(decFromString(expectedFunds));
    expect(state.withdrawn).toBe(decFromInt(742));
    expect(state.leases).toEqual([
      expect.objectContaining({ closedHeight: 500, closedAt: CHAIN_CLOSE_TIME, withdrawn: decFromInt(742), balance: 0n, unsettled: decFromInt(5775) })
    ]);
    expect(state.bids.map(bid => bid.closedHeight)).toEqual([500]);
    expect(state.events.filter(event => event.height === 500)).toEqual([expect.objectContaining({ type: "closed", details: { reason: "close_event" } })]);
  });

  it("leaves a lease closed before the forced close out of it", () => {
    const { states } = setup();
    const secondLease = { ...LEASE_KEY, gseq: 2 };

    applyBlockChanges(
      states,
      block(100, [create({ deposit: "50000", denom: AXL_USDC, groups: twoGroups() }), bidCreated("8.25"), { ...bidCreated("4.33"), key: secondLease }]),
      USDC_FORCED_CLOSE_AT_500
    );
    applyBlockChanges(states, block(110, [leaseCreated(), { kind: "leaseCreated", key: secondLease }]), USDC_FORCED_CLOSE_AT_500);
    applyBlockChanges(states, block(150, [{ kind: "bidClosed", key: secondLease }]), USDC_FORCED_CLOSE_AT_500);

    applyBlockChanges(states, block(500, [{ kind: "deploymentClosedEvent", key: KEY }]), USDC_FORCED_CLOSE_AT_500);

    const state = get(states);
    expect(
      state.leases.map(lease => ({
        gseq: lease.gseq,
        closedHeight: lease.closedHeight,
        withdrawn: lease.withdrawn,
        balance: lease.balance,
        unsettled: lease.unsettled
      }))
    ).toEqual([
      { gseq: 1, closedHeight: 500, withdrawn: 0n, balance: 0n, unsettled: decFromString("5362.5") },
      { gseq: 2, closedHeight: 150, withdrawn: decFromInt(173), balance: decFromString("0.2"), unsettled: 0n }
    ]);
    expect(state.balance).toBe(decFromString("44134.3"));
  });

  it("leaves an axlUSDC deployment closed before the forced-close height as it was", () => {
    const { states } = setupLeaseWithdrawnAt200({ denom: AXL_USDC, deposit: "50000", rules: USDC_FORCED_CLOSE_AT_500 });
    applyBlockChanges(states, block(300, [{ kind: "deploymentClosed", key: KEY }]), USDC_FORCED_CLOSE_AT_500);
    const closedByMessage = JSON.stringify(get(states), stringifyBigInt);

    applyBlockChanges(states, block(500, [{ kind: "deploymentClosedEvent", key: KEY }]), USDC_FORCED_CLOSE_AT_500);

    expect(JSON.stringify({ ...get(states), lastProcessedHeight: 300 }, stringifyBigInt)).toBe(closedByMessage);
  });

  it.each([
    ["a deployment in uakt at the forced-close height", "uakt", 500, USDC_FORCED_CLOSE_AT_500],
    ["an axlUSDC deployment one block before the forced-close height", AXL_USDC, 499, USDC_FORCED_CLOSE_AT_500],
    ["an axlUSDC deployment one block after the forced-close height", AXL_USDC, 501, USDC_FORCED_CLOSE_AT_500],
    ["an axlUSDC deployment on a network without a forced close", AXL_USDC, 500, { ...USDC_FORCED_CLOSE_AT_500, usdcForcedCloseHeight: null }]
  ])("settles and pays %s when a chain event closes it", (_, denom, closeHeight, rules) => {
    const { states } = setupLeaseWithdrawnAt200({ denom, deposit: "50000", rules });

    applyBlockChanges(states, block(closeHeight, [{ kind: "deploymentClosedEvent", key: KEY }]), rules);

    const state = get(states);
    expect(state.lastWithdrawHeight).toBe(closeHeight);
    expect(state.leases[0].withdrawn).toBe(decFromInt(742 + Math.floor(0.5 + 8.25 * (closeHeight - 200))));
  });

  it("skips a duplicate block per deployment via the watermark but applies later blocks", () => {
    const { states } = setup();

    applyBlockChanges(states, block(100, [create({}), bidCreated("10")]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);
    const snapshot = JSON.stringify(get(states), stringifyBigInt);

    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);

    expect(JSON.stringify(get(states), stringifyBigInt)).toBe(snapshot);
    expect(get(states).leases).toHaveLength(1);

    applyBlockChanges(states, block(150, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), FRACTIONAL_SETTLEMENT);
    expect(get(states).lastWithdrawHeight).toBe(150);
  });

  it("reports orphan references without mutating state", () => {
    const { states } = setup();

    const warnings = applyBlockChanges(states, block(100, [{ kind: "deploymentDeposited", key: KEY, amount: "5", depositor: null }]), FRACTIONAL_SETTLEMENT);

    expect(states.size).toBe(0);
    expect(warnings).toEqual([{ code: "AKASH_ORPHAN_REFERENCE", kind: "deploymentDeposited", owner: OWNER, dseq: "42", height: 100 }]);
  });

  it("ignores provider changes without warning or mutating state", () => {
    const { states } = setup();

    const warnings = applyBlockChanges(states, block(100, [{ kind: "providerDeleted", owner: OWNER }]), FRACTIONAL_SETTLEMENT);

    expect(states.size).toBe(0);
    expect(warnings).toEqual([]);
  });

  it("applies close-event fallbacks with settlement, only when not already closed", () => {
    const { states } = setup();

    applyBlockChanges(states, block(100, [create({ deposit: "10000" }), bidCreated("10")]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(120, [{ kind: "leaseClosedEvent", key: KEY, gseq: 1, oseq: 1, bseq: null, provider: PROVIDER }]), FRACTIONAL_SETTLEMENT);

    let state = get(states);
    expect(state.leases[0].closedHeight).toBe(120);
    expect(state.leases[0].withdrawn).toBe(decFromInt(100));
    expect(state.closedHeight).toBeNull();

    applyBlockChanges(states, block(130, [{ kind: "deploymentClosedEvent", key: KEY }]), FRACTIONAL_SETTLEMENT);
    state = get(states);
    expect(state.closedHeight).toBe(130);
    expect(state.closeReason).toBe("close_event");

    applyBlockChanges(states, block(140, [{ kind: "deploymentClosedEvent", key: KEY }]), FRACTIONAL_SETTLEMENT);
    expect(get(states).closedHeight).toBe(130);
  });

  it("tracks group lifecycle transitions without reopening a closed group", () => {
    const { states } = setup();

    applyBlockChanges(states, block(100, [create({})]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(110, [{ kind: "groupPaused", key: KEY, gseq: 1 }]), FRACTIONAL_SETTLEMENT);
    expect(get(states).groups[0].state).toBe("paused");

    applyBlockChanges(states, block(120, [{ kind: "groupClosed", key: KEY, gseq: 1 }]), FRACTIONAL_SETTLEMENT);
    expect(get(states).groups[0]).toMatchObject({ state: "closed", closedHeight: 120 });

    applyBlockChanges(states, block(130, [{ kind: "groupStarted", key: KEY, gseq: 1 }]), FRACTIONAL_SETTLEMENT);
    expect(get(states).groups[0].state).toBe("closed");
  });

  it("assigns sequential event ordinals within a block", () => {
    const { states } = setup();

    applyBlockChanges(states, block(100, [create({}), { kind: "deploymentUpdated", key: KEY }, bidCreated("10")]), FRACTIONAL_SETTLEMENT);

    expect(get(states).events.map(event => [event.type, event.ordinal])).toEqual([
      ["created", 0],
      ["updated", 1],
      ["bid_created", 2]
    ]);
  });

  it("tolerates a zero-rate lease from an unparseable bid price without dividing by zero", () => {
    const { states } = setup();

    applyBlockChanges(states, block(100, [create({ deposit: "1000" }), bidCreated("not-a-number")]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);

    expect(() => applyBlockChanges(states, block(150, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), FRACTIONAL_SETTLEMENT)).not.toThrow();

    const state = get(states);
    expect(state.leases[0].price).toBe(0n);
    expect(state.leases[0].withdrawn).toBe(0n);
    expect(state.balance).toBe(decFromInt(1000));
    expect(state.closedHeight).toBeNull();
  });

  it("warns and creates a zero-rate lease when the matching bid is missing", () => {
    const { states } = setup();

    applyBlockChanges(states, block(100, [create({})]), FRACTIONAL_SETTLEMENT);
    const warnings = applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);

    expect(warnings).toEqual([{ code: "AKASH_ORPHAN_REFERENCE", kind: "leaseCreated", owner: OWNER, dseq: "42", height: 110 }]);
    expect(get(states).leases).toHaveLength(1);
    expect(get(states).leases[0].price).toBe(0n);
  });

  it("closes the order's other open bids when a lease is created", () => {
    const { states } = setup();
    const rivalBid = { ...LEASE_KEY, provider: "akash1rival" };

    applyBlockChanges(
      states,
      block(100, [create({}), bidCreated("10"), { kind: "bidCreated", key: rivalBid, price: "9", priceDenom: "uakt" }]),
      FRACTIONAL_SETTLEMENT
    );
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    expect(state.bids.find(bid => bid.provider === PROVIDER)).toMatchObject({ state: "active" });
    expect(state.bids.find(bid => bid.provider === "akash1rival")).toMatchObject({ state: "closed", closedHeight: 110 });
  });

  it("moves an overdraw close to the block of the chain's later close events without touching the money", () => {
    const { states } = setup();
    applyBlockChanges(states, block(100, [create({ deposit: "1000" }), bidCreated("10")]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(300, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), FRACTIONAL_SETTLEMENT);
    const overdrawn = structuredClone(get(states));

    applyBlockChanges(
      states,
      block(409, [{ kind: "leaseWithdrawn", key: LEASE_KEY }, { kind: "deploymentClosedEvent", key: KEY }, leaseClosedEvent({ bseq: 0 })], CHAIN_CLOSE_TIME),
      FRACTIONAL_SETTLEMENT
    );

    const state = get(states);
    expect(state).toMatchObject({ closedHeight: 409, closedAt: CHAIN_CLOSE_TIME, closeReason: "overdrawn" });
    expect(state.leases[0]).toMatchObject({ closedHeight: 409, closedAt: CHAIN_CLOSE_TIME });
    expect(state.bids[0]).toMatchObject({ state: "closed", closedHeight: 409 });
    expect(overdrawn).toMatchObject({ closedHeight: 300, closedAt: BLOCK_TIME });
    expect(overdrawn.leases[0]).toMatchObject({ closedHeight: 300, closedAt: BLOCK_TIME, closedBySettlement: true });
    expect(overdrawn.bids[0]).toMatchObject({ closedHeight: 300, closedBySettlement: true });
    expect(state.leases[0].closedBySettlement).toBe(false);
    expect(state.bids[0].closedBySettlement).toBe(false);
    expect({ balance: state.balance, withdrawn: state.withdrawn, deposit: state.deposit }).toEqual({
      balance: overdrawn.balance,
      withdrawn: overdrawn.withdrawn,
      deposit: overdrawn.deposit
    });
    expect(state.leases[0]).toMatchObject({
      balance: overdrawn.leases[0].balance,
      withdrawn: overdrawn.leases[0].withdrawn,
      predictedClosedHeight: overdrawn.leases[0].predictedClosedHeight
    });
    expect(state.events.filter(event => event.height === 409)).toEqual([
      { height: 409, ordinal: 0, txIndex: 0, msgIndex: 0, type: "lease_withdrawn", details: { gseq: 1, oseq: 1, bseq: 0, provider: PROVIDER } },
      { height: 409, ordinal: 1, txIndex: 0, msgIndex: 1, type: "closed", details: { reason: "overdrawn", overdrawnAtHeight: 300 } }
    ]);
  });

  it("moves only the lease and bid a later chain lease-close event names, then the rest with the deployment's close event", () => {
    const { states } = setup();
    const secondLease = { ...LEASE_KEY, gseq: 2 };
    applyBlockChanges(
      states,
      block(100, [create({ deposit: "1000", groups: twoGroups() }), bidCreated("10"), { ...bidCreated("30"), key: secondLease }]),
      FRACTIONAL_SETTLEMENT
    );
    applyBlockChanges(states, block(110, [leaseCreated(), { kind: "leaseCreated", key: secondLease }]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(300, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), FRACTIONAL_SETTLEMENT);

    applyBlockChanges(states, block(409, [leaseClosedEvent({ gseq: 2 })], CHAIN_CLOSE_TIME), FRACTIONAL_SETTLEMENT);

    let state = get(states);
    expect(state).toMatchObject({ closedHeight: 300, closedAt: BLOCK_TIME });
    expect(state.leases.map(lease => ({ gseq: lease.gseq, closedHeight: lease.closedHeight, closedAt: lease.closedAt }))).toEqual([
      { gseq: 1, closedHeight: 300, closedAt: BLOCK_TIME },
      { gseq: 2, closedHeight: 409, closedAt: CHAIN_CLOSE_TIME }
    ]);
    expect(state.bids.map(bid => ({ gseq: bid.gseq, closedHeight: bid.closedHeight }))).toEqual([
      { gseq: 1, closedHeight: 300 },
      { gseq: 2, closedHeight: 409 }
    ]);
    expect(state.events.filter(event => event.height === 409)).toEqual([
      { height: 409, ordinal: 0, txIndex: 0, msgIndex: 0, type: "lease_closed", details: { gseq: 2, oseq: 1, bseq: 0, provider: PROVIDER } }
    ]);

    applyBlockChanges(states, block(500, [{ kind: "deploymentClosedEvent", key: KEY }]), FRACTIONAL_SETTLEMENT);

    state = get(states);
    expect(state.closedHeight).toBe(500);
    expect(state.leases.map(lease => lease.closedHeight)).toEqual([500, 409]);
    expect(state.bids.map(bid => bid.closedHeight)).toEqual([500, 409]);
    expect(state.events.at(-1)?.details).toEqual({ reason: "overdrawn", overdrawnAtHeight: 300 });
  });

  it("matches a later legacy lease-close event, which carries no bseq, to the overdrawn lease", () => {
    const { states } = setup();
    applyBlockChanges(states, block(100, [create({ deposit: "1000" }), bidCreated("10")]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(300, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), FRACTIONAL_SETTLEMENT);

    applyBlockChanges(states, block(409, [leaseClosedEvent({})]), FRACTIONAL_SETTLEMENT);

    expect(get(states).leases[0].closedHeight).toBe(409);
  });

  it("moves an overdrawn lease that never had a bid on a later chain lease-close event", () => {
    const { states } = setup();
    const bidlessLease = { ...LEASE_KEY, gseq: 2 };
    applyBlockChanges(states, block(100, [create({ deposit: "1000", groups: twoGroups() }), bidCreated("10")]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated(), { kind: "leaseCreated", key: bidlessLease }]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(300, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), FRACTIONAL_SETTLEMENT);

    applyBlockChanges(states, block(409, [leaseClosedEvent({ gseq: 2 })]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    expect(state.leases.map(lease => lease.closedHeight)).toEqual([300, 409]);
    expect(state.bids.map(bid => bid.closedHeight)).toEqual([300]);
  });

  it("ignores chain close events that arrive in the block of the overdraw", () => {
    const { states } = setup();
    applyBlockChanges(states, block(100, [create({ deposit: "1000" }), bidCreated("10")]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);

    applyBlockChanges(
      states,
      block(300, [{ kind: "leaseWithdrawn", key: LEASE_KEY }, { kind: "deploymentClosedEvent", key: KEY }, leaseClosedEvent({ bseq: 0 })]),
      FRACTIONAL_SETTLEMENT
    );

    const state = get(states);
    expect(state.closedHeight).toBe(300);
    expect(state.leases[0]).toMatchObject({ closedHeight: 300, closedBySettlement: false });
    expect(state.bids[0]).toMatchObject({ closedHeight: 300, closedBySettlement: false });
    expect(state.events.map(event => event.type)).toEqual(["created", "bid_created", "lease_created", "closed", "lease_withdrawn"]);
  });

  it("takes the chain's lease-close event in the block of the overdraw as the close of that lease alone", () => {
    const { states } = setup();
    const secondLease = { ...LEASE_KEY, gseq: 2 };
    applyBlockChanges(
      states,
      block(100, [create({ deposit: "1000", groups: twoGroups() }), bidCreated("10"), { ...bidCreated("30"), key: secondLease }]),
      FRACTIONAL_SETTLEMENT
    );
    applyBlockChanges(states, block(110, [leaseCreated(), { kind: "leaseCreated", key: secondLease }]), FRACTIONAL_SETTLEMENT);

    applyBlockChanges(states, block(300, [{ kind: "leaseWithdrawn", key: LEASE_KEY }, leaseClosedEvent({ gseq: 2 })]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(409, [{ kind: "deploymentClosedEvent", key: KEY }]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    expect(state.leases.map(lease => ({ gseq: lease.gseq, closedHeight: lease.closedHeight }))).toEqual([
      { gseq: 1, closedHeight: 409 },
      { gseq: 2, closedHeight: 300 }
    ]);
    expect(state.bids.map(bid => ({ gseq: bid.gseq, closedHeight: bid.closedHeight }))).toEqual([
      { gseq: 1, closedHeight: 409 },
      { gseq: 2, closedHeight: 300 }
    ]);
    expect(state.events.filter(event => event.type === "lease_closed")).toEqual([]);
  });

  it("leaves a close made by a message where it is when chain close events arrive later", () => {
    const { states } = setup();
    applyBlockChanges(states, block(100, [create({}), bidCreated("10")]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(200, [{ kind: "deploymentClosed", key: KEY }]), FRACTIONAL_SETTLEMENT);
    const eventCount = get(states).events.length;

    applyBlockChanges(states, block(409, [{ kind: "deploymentClosedEvent", key: KEY }, leaseClosedEvent({ bseq: 0 })]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    expect(state).toMatchObject({ closedHeight: 200, closeReason: "close_message" });
    expect(state.leases[0]).toMatchObject({ closedHeight: 200, closedBySettlement: false });
    expect(state.bids[0]).toMatchObject({ closedHeight: 200, closedBySettlement: false });
    expect(state.events).toHaveLength(eventCount);
  });

  it("marks no bid or lease as closed by the settlement while the deployment is funded", () => {
    const { states } = setup();
    applyBlockChanges(states, block(100, [create({}), bidCreated("10")]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    expect(state.bids[0].closedBySettlement).toBe(false);
    expect(state.leases[0].closedBySettlement).toBe(false);
  });

  it("moves a bid the settlement closed to the block of a later message that closes it, and no further", () => {
    const { states } = setup();
    const bidWithoutLease = { ...LEASE_KEY, gseq: 2 };
    applyBlockChanges(
      states,
      block(100, [create({ deposit: "1000", groups: twoGroups() }), bidCreated("10"), { ...bidCreated("30"), key: bidWithoutLease }]),
      FRACTIONAL_SETTLEMENT
    );
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(300, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), FRACTIONAL_SETTLEMENT);

    applyBlockChanges(states, block(350, [{ kind: "bidClosed", key: bidWithoutLease }]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(409, [{ kind: "deploymentClosedEvent", key: KEY }]), FRACTIONAL_SETTLEMENT);

    expect(get(states).bids.map(bid => ({ gseq: bid.gseq, closedHeight: bid.closedHeight, closedBySettlement: bid.closedBySettlement }))).toEqual([
      { gseq: 1, closedHeight: 409, closedBySettlement: false },
      { gseq: 2, closedHeight: 350, closedBySettlement: false }
    ]);
  });

  it("leaves a bid closed by message alone when a later chain event moves its lease", () => {
    const { states } = setup();
    applyBlockChanges(states, block(100, [create({ deposit: "1000" }), bidCreated("10")]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(300, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(350, [{ kind: "bidClosed", key: LEASE_KEY }]), FRACTIONAL_SETTLEMENT);

    applyBlockChanges(states, block(409, [leaseClosedEvent({ bseq: 0 })]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    expect(state.leases[0].closedHeight).toBe(409);
    expect(state.bids[0].closedHeight).toBe(350);
  });

  it("leaves a bid its owner closed in the block of the overdraw where it is when the chain closes the deployment later", () => {
    const { states } = setup();
    const bidWithoutLease = { ...LEASE_KEY, gseq: 2 };
    applyBlockChanges(
      states,
      block(100, [create({ deposit: "1000", groups: twoGroups() }), bidCreated("10"), { ...bidCreated("30"), key: bidWithoutLease }]),
      FRACTIONAL_SETTLEMENT
    );
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(
      states,
      block(300, [
        { kind: "bidClosed", key: bidWithoutLease },
        { kind: "leaseWithdrawn", key: LEASE_KEY }
      ]),
      FRACTIONAL_SETTLEMENT
    );

    applyBlockChanges(states, block(409, [{ kind: "deploymentClosedEvent", key: KEY }]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    expect(state.closedHeight).toBe(409);
    expect(state.bids.map(bid => ({ gseq: bid.gseq, closedHeight: bid.closedHeight }))).toEqual([
      { gseq: 1, closedHeight: 409 },
      { gseq: 2, closedHeight: 300 }
    ]);
  });

  it.each([
    ["lease close", { kind: "leaseClosed" }],
    ["bid close", { kind: "bidClosed" }]
  ] as const)("leaves a lease and its bid where a %s message closed them when that message's settlement overdrew", (_, closeMessage) => {
    const { states } = setup();
    const secondLease = { ...LEASE_KEY, gseq: 2 };
    applyBlockChanges(
      states,
      block(100, [create({ deposit: "1000", groups: twoGroups() }), bidCreated("10"), { ...bidCreated("30"), key: secondLease }]),
      FRACTIONAL_SETTLEMENT
    );
    applyBlockChanges(states, block(110, [leaseCreated(), { kind: "leaseCreated", key: secondLease }]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(300, [{ ...closeMessage, key: secondLease }]), FRACTIONAL_SETTLEMENT);
    const overdrawn = structuredClone(get(states));

    applyBlockChanges(states, block(409, [{ kind: "deploymentClosedEvent", key: KEY }, leaseClosedEvent({ gseq: 2 })]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    expect(overdrawn).toMatchObject({ closedHeight: 300, closeReason: "overdrawn" });
    expect(overdrawn.leases.map(lease => lease.closedBySettlement)).toEqual([true, false]);
    expect(overdrawn.bids.map(bid => bid.closedBySettlement)).toEqual([true, false]);
    expect(state.leases.map(lease => lease.closedHeight)).toEqual([409, 300]);
    expect(state.bids.map(bid => bid.closedHeight)).toEqual([409, 300]);
  });

  it("moves a lease the settlement closed only once, leaving it at the chain's lease-close block when the deployment closes later", () => {
    const { states } = setup();
    applyBlockChanges(states, block(100, [create({ deposit: "1000" }), bidCreated("10")]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(110, [leaseCreated()]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(300, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(409, [leaseClosedEvent({ bseq: 0 })]), FRACTIONAL_SETTLEMENT);

    applyBlockChanges(states, block(409, [leaseClosedEvent({ bseq: 0 })]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(500, [leaseClosedEvent({ bseq: 0 }), { kind: "deploymentClosedEvent", key: KEY }]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    expect(state.closedHeight).toBe(500);
    expect(state.leases[0]).toMatchObject({ closedHeight: 409, closedBySettlement: false });
    expect(state.bids[0]).toMatchObject({ closedHeight: 409, closedBySettlement: false });
  });

  it("leaves a lease closed by message before the overdraw where it is", () => {
    const { states } = setup();
    const secondLease = { ...LEASE_KEY, gseq: 2 };
    applyBlockChanges(
      states,
      block(100, [create({ deposit: "1000", groups: twoGroups() }), bidCreated("10"), { ...bidCreated("30"), key: secondLease }]),
      FRACTIONAL_SETTLEMENT
    );
    applyBlockChanges(states, block(110, [leaseCreated(), { kind: "leaseCreated", key: secondLease }]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(120, [{ kind: "leaseClosed", key: secondLease }]), FRACTIONAL_SETTLEMENT);
    applyBlockChanges(states, block(300, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), FRACTIONAL_SETTLEMENT);
    const eventCount = get(states).events.length;

    applyBlockChanges(states, block(409, [leaseClosedEvent({ gseq: 2 })]), FRACTIONAL_SETTLEMENT);

    const state = get(states);
    expect(state.closedHeight).toBe(300);
    expect(state.leases.map(lease => lease.closedHeight)).toEqual([300, 120]);
    expect(state.events).toHaveLength(eventCount);

    applyBlockChanges(states, block(500, [{ kind: "deploymentClosedEvent", key: KEY }]), FRACTIONAL_SETTLEMENT);

    expect(get(states).leases.map(lease => lease.closedHeight)).toEqual([500, 120]);
  });

  function setup() {
    return { states: new Map<string, DeploymentAggState>() };
  }

  function setupPaymentLeftOpenAt150(input: { deposit: string; sameBlockChanges?: AkashChangeBody[] }) {
    const states = new Map<string, DeploymentAggState>();
    const secondLease = { ...LEASE_KEY, gseq: 2 };

    applyBlockChanges(
      states,
      block(10, [create({ deposit: input.deposit, groups: twoGroups() }), bidCreated("8"), { ...bidCreated("8"), key: secondLease }]),
      PAYMENT_LEFT_OPEN_FROM_150_UNTIL_200
    );
    applyBlockChanges(states, block(120, [leaseCreated(), { kind: "leaseCreated", key: secondLease }]), PAYMENT_LEFT_OPEN_FROM_150_UNTIL_200);
    applyBlockChanges(
      states,
      block(150, [{ kind: "bidClosed", key: secondLease }, { kind: "bidClosed", key: LEASE_KEY }, ...(input.sameBlockChanges ?? [])]),
      PAYMENT_LEFT_OPEN_FROM_150_UNTIL_200
    );

    return { states };
  }

  function setupLeaseOwed640At(input: { height: number; deposit: string }) {
    const states = new Map<string, DeploymentAggState>();

    applyBlockChanges(states, block(10, [create({ deposit: input.deposit }), bidCreated("8")]), OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300);
    applyBlockChanges(states, block(input.height - 80, [leaseCreated()]), OVERDRAWING_CLOSE_DISCARDED_FROM_100_UNTIL_300);

    return { states };
  }

  function setupCloseInBlockThatSettled(input: { closeHeight: number; deposit: string; closing: AkashChangeBody }) {
    const states = new Map<string, DeploymentAggState>();
    const secondLease = { ...LEASE_KEY, gseq: 2 };

    applyBlockChanges(
      states,
      block(10, [create({ deposit: input.deposit, groups: twoGroups() }), bidCreated("8"), { ...bidCreated("8"), key: secondLease }]),
      NO_SAME_BLOCK_PAYOUT_FROM_100_UNTIL_200
    );
    applyBlockChanges(
      states,
      block(input.closeHeight - 30, [leaseCreated(), { kind: "leaseCreated", key: secondLease }]),
      NO_SAME_BLOCK_PAYOUT_FROM_100_UNTIL_200
    );
    applyBlockChanges(states, block(input.closeHeight, [{ kind: "leaseWithdrawn", key: secondLease }, input.closing]), NO_SAME_BLOCK_PAYOUT_FROM_100_UNTIL_200);

    return { states };
  }

  function leasePayment(lease: DeploymentAggState["leases"][number]) {
    return { gseq: lease.gseq, closedHeight: lease.closedHeight, paymentLeftOpen: lease.paymentLeftOpen, withdrawn: lease.withdrawn, balance: lease.balance };
  }

  function setupLeaseWithdrawnAt200(input: { denom: string; deposit: string; rules: EscrowRules }) {
    const states = new Map<string, DeploymentAggState>();

    applyBlockChanges(states, block(100, [create({ deposit: input.deposit, denom: input.denom }), bidCreated("8.25")]), input.rules);
    applyBlockChanges(states, block(110, [leaseCreated()]), input.rules);
    applyBlockChanges(states, block(200, [{ kind: "leaseWithdrawn", key: LEASE_KEY }]), input.rules);

    return { states };
  }

  function leaseClosedEvent(input: { gseq?: number; bseq?: number }): AkashChangeBody {
    return { kind: "leaseClosedEvent", key: KEY, gseq: input.gseq ?? 1, oseq: 1, bseq: input.bseq ?? null, provider: PROVIDER };
  }

  function get(states: Map<string, DeploymentAggState>): DeploymentAggState {
    const state = states.get(stateKey(KEY));
    if (!state) {
      throw new Error("deployment state missing");
    }
    return state;
  }

  function block(height: number, bodies: AkashChangeBody[], datetime = BLOCK_TIME): AkashBlockChanges {
    return {
      height,
      datetime,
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

  function stringifyBigInt(_: string, value: unknown): unknown {
    return typeof value === "bigint" ? value.toString() : value;
  }
});
