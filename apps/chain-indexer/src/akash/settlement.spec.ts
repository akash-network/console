import { describe, expect, it } from "vitest";

import { decFromInt, decFromString } from "@src/akash/dec";
import type { EscrowRules, SettlementDeployment, SettlementLease } from "@src/akash/settlement";
import { settle, settleOnLeaseCreation } from "@src/akash/settlement";

const FRACTIONAL_SETTLEMENT: EscrowRules = {
  paymentOrderSettlementHeight: Number.POSITIVE_INFINITY,
  wholeUnitSettlementHeight: Number.POSITIVE_INFINITY,
  sameBlockPayoutHeight: Number.POSITIVE_INFINITY,
  usdcForcedCloseHeight: null
};
const PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200: EscrowRules = {
  paymentOrderSettlementHeight: 150,
  wholeUnitSettlementHeight: 200,
  sameBlockPayoutHeight: 200,
  usdcForcedCloseHeight: null
};

describe("settle", () => {
  it("accrues a single lease's earnings for the full height delta", () => {
    const { deployment, leases } = setup({ balance: "1000000", leasePrices: ["10"], lastWithdrawHeight: 100 });

    const result = settle(deployment, leases, 150, FRACTIONAL_SETTLEMENT);

    expect(result).toEqual({ blockRate: decFromInt(10), overdrawn: false });
    expect(deployment.balance).toBe(decFromInt(1000000 - 500));
    expect(deployment.lastWithdrawHeight).toBe(150);
    expect(leases[0].balance).toBe(decFromInt(500));
    expect(leases[0].closedHeight).toBeNull();
  });

  it("is a no-op when already settled at this height", () => {
    const { deployment, leases } = setup({ balance: "1000", leasePrices: ["10"], lastWithdrawHeight: 150 });

    const result = settle(deployment, leases, 150, FRACTIONAL_SETTLEMENT);

    expect(result).toEqual({ blockRate: decFromInt(10), overdrawn: false });
    expect(deployment.balance).toBe(decFromInt(1000));
    expect(leases[0].balance).toBe(0n);
  });

  it("only stamps the settlement height when no leases are open", () => {
    const { deployment } = setup({ balance: "1000", leasePrices: [], lastWithdrawHeight: null });

    const result = settle(deployment, [], 150, FRACTIONAL_SETTLEMENT);

    expect(result).toEqual({ blockRate: 0n, overdrawn: false });
    expect(deployment.lastWithdrawHeight).toBe(150);
    expect(deployment.balance).toBe(decFromInt(1000));
  });

  it("splits full-block accrual between leases at their own rates", () => {
    const { deployment, leases } = setup({ balance: "10000", leasePrices: ["10", "30"], lastWithdrawHeight: 100 });

    settle(deployment, leases, 110, FRACTIONAL_SETTLEMENT);

    expect(leases[0].balance).toBe(decFromInt(100));
    expect(leases[1].balance).toBe(decFromInt(300));
    expect(deployment.balance).toBe(decFromInt(10000 - 400));
  });

  it("accrues fractional DecCoin rates exactly", () => {
    const { deployment, leases } = setup({ balance: "1000", leasePrices: ["1.5"], lastWithdrawHeight: 0 });

    settle(deployment, leases, 101, FRACTIONAL_SETTLEMENT);

    expect(leases[0].balance).toBe(decFromString("151.5"));
    expect(deployment.balance).toBe(decFromString("848.5"));
  });

  it("distributes the remaining balance by rate weight and closes everything on overdraw", () => {
    const { deployment, leases } = setup({ balance: "100", leasePrices: ["10", "30"], lastWithdrawHeight: 100 });

    const result = settle(deployment, leases, 110, FRACTIONAL_SETTLEMENT);

    expect(result).toEqual({ blockRate: decFromInt(40), overdrawn: true });
    expect(leases[0].balance).toBe(decFromInt(20 + 5));
    expect(leases[1].balance).toBe(decFromInt(60 + 15));
    expect(deployment.balance).toBe(0n);
    expect(deployment.closedHeight).toBe(110);
    expect(deployment.lastWithdrawHeight).toBe(110);
    expect(leases[0].closedHeight).toBe(110);
    expect(leases[1].closedHeight).toBe(110);
  });

  it("keeps the close height of a lease that closed before the overdraw while its payment stayed open", () => {
    const { deployment, leases } = setup({ balance: "100", leasePrices: ["10", "30"], lastWithdrawHeight: 100 });
    leases[0].closedHeight = 101;

    settle(deployment, leases, 110, FRACTIONAL_SETTLEMENT);

    expect(leases.map(lease => lease.closedHeight)).toEqual([101, 110]);
  });

  it("leaves at most one unit of rounding dust on an overdraw with uneven weights", () => {
    const { deployment, leases } = setup({ balance: "100", leasePrices: ["1", "1", "1"], lastWithdrawHeight: 0 });

    const result = settle(deployment, leases, 1000, FRACTIONAL_SETTLEMENT);

    expect(result.overdrawn).toBe(true);
    expect(deployment.balance).toBeGreaterThanOrEqual(0n);
    expect(deployment.balance).toBeLessThanOrEqual(decFromInt(1));
    const totalAccrued = leases.reduce((sum, lease) => sum + lease.balance, 0n);
    expect(totalAccrued + deployment.balance).toBe(decFromInt(100));
  });

  it("accrues nothing and cannot overdraw when every open lease has a zero rate", () => {
    const { deployment, leases } = setup({ balance: "1000", leasePrices: ["0"], lastWithdrawHeight: 100 });

    const result = settle(deployment, leases, 150, FRACTIONAL_SETTLEMENT);

    expect(result).toEqual({ blockRate: 0n, overdrawn: false });
    expect(deployment.balance).toBe(decFromInt(1000));
    expect(deployment.lastWithdrawHeight).toBe(150);
    expect(leases[0].balance).toBe(0n);
    expect(deployment.closedHeight).toBeNull();
  });

  it("matches a one-shot settlement when settled incrementally", () => {
    const incremental = setup({ balance: "100000", leasePrices: ["7"], lastWithdrawHeight: 0 });
    const oneShot = setup({ balance: "100000", leasePrices: ["7"], lastWithdrawHeight: 0 });

    settle(incremental.deployment, incremental.leases, 100, FRACTIONAL_SETTLEMENT);
    settle(incremental.deployment, incremental.leases, 250, FRACTIONAL_SETTLEMENT);
    settle(incremental.deployment, incremental.leases, 400, FRACTIONAL_SETTLEMENT);
    settle(oneShot.deployment, oneShot.leases, 400, FRACTIONAL_SETTLEMENT);

    expect(incremental.deployment.balance).toBe(oneShot.deployment.balance);
    expect(incremental.leases[0].balance).toBe(oneShot.leases[0].balance);
  });

  describe("from the whole-unit settlement height", () => {
    it("owes each lease the whole units of its rate over the height delta", () => {
      const { deployment, leases } = setup({ balance: "1000", leasePrices: ["1.5", "2.7"], lastWithdrawHeight: 200 });

      const result = settle(deployment, leases, 203, PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200);

      expect(result).toEqual({ blockRate: decFromString("4.2"), overdrawn: false });
      expect(leases.map(lease => lease.balance)).toEqual([decFromInt(4), decFromInt(8)]);
      expect(deployment.balance).toBe(decFromInt(1000 - 12));
      expect(deployment.closedHeight).toBeNull();
    });

    it("drops the fraction at every settlement instead of carrying it to the next one", () => {
      const { deployment, leases } = setup({ balance: "1000", leasePrices: ["1.5"], lastWithdrawHeight: 200 });

      settle(deployment, leases, 201, PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200);
      settle(deployment, leases, 202, PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200);

      expect(leases[0].balance).toBe(decFromInt(2));
      expect(deployment.balance).toBe(decFromInt(998));
    });

    it("applies to a settlement at the height itself", () => {
      const { deployment, leases } = setup({ balance: "1000", leasePrices: ["1.5"], lastWithdrawHeight: 197 });

      settle(deployment, leases, 200, PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200);

      expect(leases[0].balance).toBe(decFromInt(4));
    });

    it("leaves a settlement one block earlier on fractional accrual", () => {
      const { deployment, leases } = setup({ balance: "1000", leasePrices: ["1.5"], lastWithdrawHeight: 196 });

      settle(deployment, leases, 199, PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200);

      expect(leases[0].balance).toBe(decFromString("4.5"));
    });

    it("hands a short balance to the leases in the order given and closes everything", () => {
      const { deployment, leases } = setup({ balance: "10", leasePrices: ["3", "5", "1"], lastWithdrawHeight: 200 });

      const result = settle(deployment, leases, 202, PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200);

      expect(result).toEqual({ blockRate: decFromInt(9), overdrawn: true });
      expect(leases.map(lease => lease.balance)).toEqual([decFromInt(6), decFromInt(4), 0n]);
      expect(deployment.balance).toBe(0n);
      expect(deployment.closedHeight).toBe(202);
      expect(leases.map(lease => lease.closedHeight)).toEqual([202, 202, 202]);
    });

    it("remembers what the short balance left each lease owed", () => {
      const { deployment, leases } = setup({ balance: "10", leasePrices: ["3", "5", "1"], lastWithdrawHeight: 200 });

      settle(deployment, leases, 202, PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200);

      expect(leases.map(lease => lease.unsettled)).toEqual([0n, decFromInt(6), decFromInt(2)]);
    });

    it("stays open when the balance covers exactly what the leases are owed", () => {
      const { deployment, leases } = setup({ balance: "16", leasePrices: ["3", "5"], lastWithdrawHeight: 200 });

      const result = settle(deployment, leases, 202, PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200);

      expect(result.overdrawn).toBe(false);
      expect(leases.map(lease => lease.balance)).toEqual([decFromInt(6), decFromInt(10)]);
      expect(leases.map(lease => lease.unsettled)).toEqual([0n, 0n]);
      expect(deployment.balance).toBe(0n);
      expect(deployment.closedHeight).toBeNull();
      expect(leases.map(lease => lease.closedHeight)).toEqual([null, null]);
    });

    it("stays open on a balance that the dropped fractions leave short of the full rate", () => {
      const { deployment, leases } = setup({ balance: "4", leasePrices: ["1.5"], lastWithdrawHeight: 200 });

      const result = settle(deployment, leases, 203, PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200);

      expect(result.overdrawn).toBe(false);
      expect(deployment.balance).toBe(0n);
      expect(deployment.closedHeight).toBeNull();
    });
  });

  describe("between the payment-order and the whole-unit settlement heights", () => {
    it("hands a short balance to the leases in the order given at their exact rates, without remembering the shortfall", () => {
      const { deployment, leases } = setup({ balance: "10", leasePrices: ["1.5", "5"], lastWithdrawHeight: 150 });

      const result = settle(deployment, leases, 152, PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200);

      expect(result).toEqual({ blockRate: decFromString("6.5"), overdrawn: true });
      expect(leases.map(lease => lease.balance)).toEqual([decFromInt(3), decFromInt(7)]);
      expect(leases.map(lease => lease.unsettled)).toEqual([0n, 0n]);
      expect(deployment.balance).toBe(0n);
      expect(deployment.closedHeight).toBe(152);
      expect(leases.map(lease => lease.closedHeight)).toEqual([152, 152]);
    });

    it("applies to a settlement at the payment-order height itself", () => {
      const { deployment, leases } = setup({ balance: "10", leasePrices: ["3", "5"], lastWithdrawHeight: 148 });

      settle(deployment, leases, 150, PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200);

      expect(leases.map(lease => lease.balance)).toEqual([decFromInt(6), decFromInt(4)]);
    });

    it("leaves a settlement one block earlier on the split by rate", () => {
      const { deployment, leases } = setup({ balance: "10", leasePrices: ["3", "5"], lastWithdrawHeight: 147 });

      settle(deployment, leases, 149, PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200);

      expect(leases.map(lease => lease.balance)).toEqual([decFromString("3.75"), decFromString("6.25")]);
    });
  });

  describe(settleOnLeaseCreation.name, () => {
    it("takes what the open leases are owed from the deployment without crediting them", () => {
      const { deployment, leases } = setup({ balance: "1000", leasePrices: ["1.5"], lastWithdrawHeight: 200 });
      leases[0].balance = decFromInt(7);

      const result = settleOnLeaseCreation(deployment, leases, 203, PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200);

      expect(result).toEqual({ blockRate: decFromString("1.5"), overdrawn: false });
      expect(leases[0].balance).toBe(decFromInt(7));
      expect(deployment.balance).toBe(decFromInt(1000 - 4));
      expect(deployment.lastWithdrawHeight).toBe(203);
    });

    it("applies at the payment-order height itself", () => {
      const { deployment, leases } = setup({ balance: "1000", leasePrices: ["1.5"], lastWithdrawHeight: 147 });

      settleOnLeaseCreation(deployment, leases, 150, PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200);

      expect(leases[0].balance).toBe(0n);
      expect(deployment.balance).toBe(decFromString("995.5"));
    });

    it("credits the leases one block earlier", () => {
      const { deployment, leases } = setup({ balance: "1000", leasePrices: ["1.5"], lastWithdrawHeight: 146 });

      settleOnLeaseCreation(deployment, leases, 149, PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200);

      expect(leases[0].balance).toBe(decFromString("4.5"));
      expect(deployment.balance).toBe(decFromString("995.5"));
    });

    it("credits the leases when the settlement overdraws", () => {
      const { deployment, leases } = setup({ balance: "2", leasePrices: ["1.5"], lastWithdrawHeight: 200 });

      const result = settleOnLeaseCreation(deployment, leases, 203, PAYMENT_ORDER_FROM_150_WHOLE_UNITS_FROM_200);

      expect(result.overdrawn).toBe(true);
      expect(leases[0].balance).toBe(decFromInt(2));
      expect(deployment.closedHeight).toBe(203);
    });
  });

  function setup(input: { balance: string; leasePrices: string[]; lastWithdrawHeight: number | null }) {
    const deployment: SettlementDeployment = {
      balance: decFromString(input.balance),
      lastWithdrawHeight: input.lastWithdrawHeight,
      closedHeight: null
    };
    const leases: SettlementLease[] = input.leasePrices.map(price => ({
      price: decFromString(price),
      balance: 0n,
      unsettled: 0n,
      closedHeight: null
    }));
    return { deployment, leases };
  }
});
