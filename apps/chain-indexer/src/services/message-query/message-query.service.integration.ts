import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { AccountTxs, BlockEvents, Blocks, DeploymentEvents, Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { MessageQueryService } from "@src/services/message-query/message-query.service";

const GRANT = "/cosmos.authz.v1beta1.MsgGrant";
const SEND = "/cosmos.bank.v1beta1.MsgSend";
const RANGE = { type: GRANT, fromHeight: 10, toHeight: 13, limit: 100 };

describe(MessageQueryService.name, () => {
  it("lists the type's messages in chain order with their block time and proto JSON body", async () => {
    const { service } = await setup();

    const page = await service.listByType(RANGE);

    expect(page.nextCursor).toBeNull();
    expect(page.messages).toEqual([
      { height: 10, datetime: "2026-08-11T00:01:00.000Z", txIndex: 0, index: 1, type: GRANT, data: { granter: "akash1first", grantee: "akash1grantee" } },
      { height: 11, datetime: "2026-08-11T00:01:06.000Z", txIndex: 0, index: 0, type: GRANT, data: { granter: "akash1second", grantee: "akash1grantee" } },
      { height: 11, datetime: "2026-08-11T00:01:06.000Z", txIndex: 2, index: 0, type: GRANT, data: { granter: "akash1third", grantee: "akash1grantee" } },
      { height: 12, datetime: "2026-08-11T00:01:12.000Z", txIndex: 0, index: 0, type: GRANT, data: { granter: "akash1fourth", grantee: "akash1grantee" } },
      { height: 13, datetime: "2026-08-11T00:01:18.000Z", txIndex: 0, index: 0, type: GRANT, data: null }
    ]);
  });

  it("leaves out the messages of a failed transaction and of other types", async () => {
    const { service } = await setup();

    const { messages } = await service.listByType(RANGE);

    expect(messages.filter(message => message.height === 11 && message.txIndex === 1)).toEqual([]);
    expect(messages.filter(message => message.height === 10 && message.index === 0)).toEqual([]);
  });

  it("includes both ends of the range and nothing outside it", async () => {
    const { service } = await setup();

    const { messages } = await service.listByType({ ...RANGE, fromHeight: 11, toHeight: 12 });

    expect(messages.map(message => [message.height, message.txIndex])).toEqual([
      [11, 0],
      [11, 2],
      [12, 0]
    ]);
  });

  it("pages through the messages with the cursor of the page before, and ends on a null cursor", async () => {
    const { service } = await setup();
    const everything = await service.listByType({ ...RANGE, toHeight: 14 });

    const firstPage = await service.listByType({ ...RANGE, toHeight: 14, limit: 2 });
    const secondPage = await service.listByType({ ...RANGE, toHeight: 14, limit: 2, after: firstPage.nextCursor ?? undefined });
    const lastPage = await service.listByType({ ...RANGE, toHeight: 14, limit: 2, after: secondPage.nextCursor ?? undefined });

    expect(everything.messages).toHaveLength(6);
    expect(firstPage.nextCursor).toBe("11-0-0");
    expect(secondPage.nextCursor).toBe("12-0-0");
    expect(lastPage.nextCursor).toBeNull();
    expect([...firstPage.messages, ...secondPage.messages, ...lastPage.messages]).toEqual(everything.messages);
  });

  it("returns an empty page for a type that was never indexed", async () => {
    const { service } = await setup();

    expect(await service.listByType({ ...RANGE, type: "/cosmos.gov.v1.MsgVote" })).toEqual({ messages: [], nextCursor: null });
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(DeploymentEvents);
    await db.delete(BlockEvents);
    await db.delete(AccountTxs);
    await db.delete(Messages);
    await db.delete(MessageTypes);
    await db.delete(Transactions);
    await db.delete(Blocks);

    await db.insert(Blocks).values(
      [10, 11, 12, 13, 14].map(height => ({
        height,
        datetime: new Date(Date.parse("2026-08-11T00:00:00Z") + height * 6000),
        hash: Buffer.from(`aa${height}`, "hex"),
        parentHash: null,
        proposerAddress: "PROPOSER",
        txCount: 1
      }))
    );
    const transactions: [number, number, number][] = [
      [10, 0, 0],
      [11, 0, 0],
      [11, 1, 5],
      [11, 2, 0],
      [12, 0, 0],
      [13, 0, 0],
      [14, 0, 0]
    ];
    await db.insert(Transactions).values(
      transactions.map(([height, index, code]) => ({
        height,
        index,
        hash: Buffer.from(`${height}0${index}`, "hex"),
        code,
        gasUsed: 1,
        gasWanted: 1,
        fee: []
      }))
    );

    const [grant, send] = await db
      .insert(MessageTypes)
      .values([{ type: GRANT }, { type: SEND }])
      .returning();
    const grantBy = (granter: string) => ({ granter, grantee: "akash1grantee" });
    await db.insert(Messages).values([
      { height: 10, txIndex: 0, index: 0, typeId: send.id, body: {} },
      { height: 10, txIndex: 0, index: 1, typeId: grant.id, body: grantBy("akash1first") },
      { height: 11, txIndex: 0, index: 0, typeId: grant.id, body: grantBy("akash1second") },
      { height: 11, txIndex: 1, index: 0, typeId: grant.id, body: grantBy("akash1failed") },
      { height: 11, txIndex: 2, index: 0, typeId: grant.id, body: grantBy("akash1third") },
      { height: 12, txIndex: 0, index: 0, typeId: grant.id, body: grantBy("akash1fourth") },
      { height: 13, txIndex: 0, index: 0, typeId: grant.id, body: null },
      { height: 14, txIndex: 0, index: 0, typeId: grant.id, body: grantBy("akash1fifth") }
    ]);

    return { service: container.resolve(MessageQueryService), db };
  }
});
