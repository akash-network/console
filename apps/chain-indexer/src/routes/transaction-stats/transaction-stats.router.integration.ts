import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { createApp } from "@src/app";
import { MessageTypeDays, MessageTypes, TransactionDays } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

const SEND = "/cosmos.bank.v1beta1.MsgSend";
const VOTE = "/cosmos.gov.v1.MsgVote";
const OLD_VOTE = "/cosmos.gov.v1beta1.MsgVote";

describe("transaction stats router", () => {
  it("lists the days up to the last one counted", async () => {
    const { get } = await setup();

    expect(await get("/v1/transaction-days?days=1")).toEqual({
      startsOn: "2026-10-01",
      points: [{ day: "2026-10-03", dayCount: 1, transactionCount: 30, failedCount: 3, gasUsed: 1, gasWanted: 2, fees: [{ denom: "uakt", amount: "5" }] }]
    });
  });

  it("lists the message types, the most used of late first", async () => {
    const { get } = await setup();

    expect(await get("/v1/message-types?days=2")).toEqual([
      { type: VOTE, transactionCount: 9, failedCount: 1, recentTransactionCount: 9, recentFailedCount: 1 },
      { type: SEND, transactionCount: 107, failedCount: 12, recentTransactionCount: 7, recentFailedCount: 2 },
      { type: OLD_VOTE, transactionCount: 4, failedCount: 0, recentTransactionCount: 0, recentFailedCount: 0 }
    ]);
  });

  it("has nothing before a day is counted", async () => {
    const { get, db } = await setup();
    await db.delete(MessageTypeDays);
    await db.delete(TransactionDays);

    expect(await get("/v1/transaction-days")).toEqual({ startsOn: null, points: [] });
    expect(await get("/v1/message-types")).toEqual([]);
  });

  it.each(["/v1/transaction-days?days=0", "/v1/message-types?days=10001"])("rejects %s", async path => {
    const { app } = await setup();

    expect((await app.request(path)).status).toBe(400);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(MessageTypeDays);
    await db.delete(TransactionDays);
    await db.delete(MessageTypes);

    await db.insert(TransactionDays).values(
      ["2026-10-01", "2026-10-02", "2026-10-03"].map(day => ({
        day,
        transactionCount: 30,
        failedCount: 3,
        gasUsed: 1,
        gasWanted: 2,
        fees: [{ denom: "uakt", amount: "5" }]
      }))
    );
    const [send, vote, oldVote] = await db
      .insert(MessageTypes)
      .values([{ type: SEND }, { type: VOTE }, { type: OLD_VOTE }])
      .returning();
    await db.insert(MessageTypeDays).values([
      { day: "2026-10-01", typeId: send.id, transactionCount: 100, failedCount: 10 },
      { day: "2026-10-01", typeId: oldVote.id, transactionCount: 4, failedCount: 0 },
      { day: "2026-10-02", typeId: send.id, transactionCount: 3, failedCount: 2 },
      { day: "2026-10-03", typeId: send.id, transactionCount: 4, failedCount: 0 },
      { day: "2026-10-03", typeId: vote.id, transactionCount: 9, failedCount: 1 }
    ]);

    const app = createApp("api");
    return {
      app,
      db,
      async get(path: string) {
        const response = await app.request(path);
        expect(response.status).toBe(200);
        return ((await response.json()) as { data: unknown }).data;
      }
    };
  }
});
