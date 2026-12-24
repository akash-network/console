import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, BalanceChanges, Blocks } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { AddressBalanceDaysService } from "@src/services/address-balance-days/address-balance-days.service";

const ALICE = "akash1alice000000000000000000000000000000000";
const GENESIS_HOLDER = "akash1genesis0000000000000000000000000000000";
const NOBODY = "akash1nobody0000000000000000000000000000000";

describe(AddressBalanceDaysService.name, () => {
  it("gives the balance each day ended with, quiet days included, up to the balance now", async () => {
    const { service } = await setup();

    expect(await service.list(ALICE, { denom: "uakt", days: 30 })).toEqual({
      denom: "uakt",
      points: [
        { day: "2026-12-02", balance: "150" },
        { day: "2026-12-03", balance: "150" },
        { day: "2026-12-04", balance: "150" },
        { day: "2026-12-05", balance: "120" }
      ]
    });
  });

  it("carries the balance from before the period into it", async () => {
    const { service } = await setup();

    expect((await service.list(ALICE, { denom: "uakt", days: 2 })).points).toEqual([
      { day: "2026-12-04", balance: "150" },
      { day: "2026-12-05", balance: "120" }
    ]);
  });

  it("follows one token alone", async () => {
    const { service } = await setup();

    expect((await service.list(ALICE, { denom: "uact", days: 30 })).points).toEqual([
      { day: "2026-12-04", balance: "9" },
      { day: "2026-12-05", balance: "9" }
    ]);
  });

  it("starts a genesis balance on the day of the first block", async () => {
    const { service } = await setup();

    expect((await service.list(GENESIS_HOLDER, { denom: "uakt", days: 30 })).points[0]).toEqual({ day: "2026-12-01", balance: "500" });
  });

  it("has no points for a token or an address the ledger never saw", async () => {
    const { service, db } = await setup();

    expect(await service.list(ALICE, { denom: "ibc/none", days: 30 })).toEqual({ denom: "ibc/none", points: [] });
    expect(await service.list(NOBODY, { denom: "uakt", days: 30 })).toEqual({ denom: "uakt", points: [] });

    await db.delete(Blocks);
    expect(await service.list(ALICE, { denom: "uakt", days: 30 })).toEqual({ denom: "uakt", points: [] });
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(BalanceChanges);
    await db.delete(Blocks);
    await db.delete(Accounts);

    const [alice, holder] = await db
      .insert(Accounts)
      .values([{ address: ALICE }, { address: GENESIS_HOLDER }])
      .returning();
    await db.insert(Blocks).values(
      ["2026-12-01T10:00:00Z", "2026-12-02T10:00:00Z", "2026-12-02T23:59:59Z", "2026-12-04T00:00:00Z", "2026-12-05T10:00:00Z"].map((time, index) => ({
        height: index + 1,
        datetime: new Date(time),
        hash: Buffer.from([index]),
        parentHash: null,
        proposerAddress: "P",
        txCount: 0
      }))
    );
    const change = { txIndex: null, delta: "1", reason: "transfer" as const };
    await db.insert(BalanceChanges).values([
      { ...change, accountId: holder.id, denom: "uakt", balanceAfter: "500", height: 0, eventIndex: 0 },
      { ...change, accountId: alice.id, denom: "uakt", balanceAfter: "100", height: 2, eventIndex: 0 },
      { ...change, accountId: alice.id, denom: "uakt", balanceAfter: "90", height: 3, eventIndex: 0 },
      { ...change, accountId: alice.id, denom: "uakt", balanceAfter: "150", height: 3, eventIndex: 1 },
      { ...change, accountId: alice.id, denom: "uact", balanceAfter: "9", height: 4, eventIndex: 0 },
      { ...change, accountId: alice.id, denom: "uakt", balanceAfter: "120", height: 5, eventIndex: 0 }
    ]);

    return { service: container.resolve(AddressBalanceDaysService), db };
  }
});
