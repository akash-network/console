import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import type { BlockEventLog } from "@src/db/schema";
import { BlockEvents, Blocks, DeploymentEvents, EventTypes, IndexerState, Messages, MessageTypes, Transactions } from "@src/db/schema";
import { encodeEventLog } from "@src/events/event-log-codec";
import type { ExplorerEvent } from "@src/events/explorer-events";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { GrantChangesService } from "@src/services/grant-changes/grant-changes.service";

const GRANTER = "akash1granter";
const GRANTEE = "akash1grantee";
const DEPOSIT = "/akash.escrow.v1.MsgAccountDeposit";
const GRANT = "/cosmos.authz.v1beta1.MsgGrant";
const REVOKE = "/cosmos.authz.v1beta1.MsgRevoke";
const SEND = "/cosmos.bank.v1beta1.MsgSend";
const GRANT_EVENT = "cosmos.authz.v1beta1.EventGrant";
const REVOKE_EVENT = "cosmos.authz.v1beta1.EventRevoke";
const FILTER = { granter: GRANTER, grantee: GRANTEE, msgTypeUrl: DEPOSIT };
const GRANT_BODY = {
  granter: GRANTER,
  grantee: GRANTEE,
  grant: {
    authorization: { typeUrl: "/akash.escrow.v1.DepositAuthorization", value: "CgkKBHVhY3QSATAQARoRCgR1YWN0EgkxMDAwMDAwMDA=" },
    expiration: "2027-01-09T15:07:13.247Z"
  }
};

describe(GrantChangesService.name, () => {
  it("lists the grant's changes oldest first, each with its message and the granter's coins it moved", async () => {
    const { service } = await setup();

    const changes = await service.list({ ...FILTER, afterHeight: 9, before: { height: 14, txIndex: 0 } });

    expect(changes).toEqual([
      {
        height: 10,
        txIndex: 0,
        msgIndex: 0,
        type: GRANT,
        data: expect.objectContaining({ granter: GRANTER, grantee: GRANTEE }),
        spentByGranter: [],
        receivedByGranter: []
      },
      { height: 11, txIndex: 0, msgIndex: 1, type: DEPOSIT, data: { signer: GRANTEE }, spentByGranter: ["500uact"], receivedByGranter: [] },
      { height: 11, txIndex: 2, msgIndex: 0, type: DEPOSIT, data: { signer: GRANTEE }, spentByGranter: [], receivedByGranter: ["200uact"] },
      { height: 13, txIndex: 0, msgIndex: 0, type: REVOKE, data: { granter: GRANTER, grantee: GRANTEE }, spentByGranter: [], receivedByGranter: [] }
    ]);
  });

  it("serves a grant message's authorization in a form its proto type reads back", async () => {
    const { service } = await setup();

    const [grant] = (await service.list({ ...FILTER, afterHeight: 9, before: { height: 11, txIndex: 0 } })) ?? [];

    expect(JSON.stringify(grant.data)).toContain("CgkKBHVhY3QSATAQARoRCgR1YWN0EgkxMDAwMDAwMDA=");
    expect(JSON.stringify(grant.data)).toContain("/akash.escrow.v1.DepositAuthorization");
  });

  it("leaves out a failed transaction's grant event", async () => {
    const { service } = await setup();

    const changes = (await service.list({ ...FILTER, afterHeight: 9, before: { height: 14, txIndex: 0 } })) ?? [];

    expect(changes.filter(change => change.height === 11 && change.txIndex === 1)).toEqual([]);
  });

  it("starts after the given block and stops before the given transaction", async () => {
    const { service } = await setup();

    const afterGrantBlock = (await service.list({ ...FILTER, afterHeight: 10, before: { height: 11, txIndex: 2 } })) ?? [];
    const upToSameBlock = (await service.list({ ...FILTER, afterHeight: 10, before: { height: 11, txIndex: 3 } })) ?? [];
    const upToBlockStart = (await service.list({ ...FILTER, afterHeight: 9, before: { height: 11, txIndex: 0 } })) ?? [];

    expect(afterGrantBlock.map(change => [change.height, change.txIndex])).toEqual([[11, 0]]);
    expect(upToSameBlock.map(change => [change.height, change.txIndex])).toEqual([
      [11, 0],
      [11, 2]
    ]);
    expect(upToBlockStart.map(change => [change.height, change.txIndex])).toEqual([[10, 0]]);
  });

  it("returns an empty list for a grant nothing changed, and for a window without grant events", async () => {
    const { service } = await setup();

    expect(await service.list({ ...FILTER, grantee: "akash1nobody", afterHeight: 9, before: { height: 14, txIndex: 0 } })).toEqual([]);
    expect(await service.list({ ...FILTER, afterHeight: 13, before: { height: 14, txIndex: 5 } })).toEqual([]);
  });

  it("returns an empty list while no grant event type was ever indexed", async () => {
    const { service, db } = await setup();
    await db.delete(EventTypes);

    expect(await service.list({ ...FILTER, afterHeight: 9, before: { height: 14, txIndex: 0 } })).toEqual([]);
  });

  it("returns null for a block that is not indexed yet", async () => {
    const { service } = await setup();

    expect(await service.list({ ...FILTER, afterHeight: 9, before: { height: 15, txIndex: 0 } })).toBeNull();
  });

  it("returns null while a replay of the event log has not reached the block, and lists again once it has", async () => {
    const { service, db } = await setup();
    await db.insert(IndexerState).values({ stream: "replay:events", lastHeight: 12, updatedAt: new Date() });

    expect(await service.list({ ...FILTER, afterHeight: 9, before: { height: 13, txIndex: 0 } })).toBeNull();
    expect(await service.list({ ...FILTER, afterHeight: 9, before: { height: 12, txIndex: 0 } })).toHaveLength(3);
  });

  it("is not held back by a replay of another module", async () => {
    const { service, db } = await setup();
    await db.insert(IndexerState).values({ stream: "replay:akash", lastHeight: 1, updatedAt: new Date() });

    expect(await service.list({ ...FILTER, afterHeight: 9, before: { height: 14, txIndex: 0 } })).toHaveLength(4);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(IndexerState);
    await db.delete(DeploymentEvents);
    await db.delete(BlockEvents);
    await db.delete(EventTypes);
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
      [13, 0, 0]
    ];
    await db
      .insert(Transactions)
      .values(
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

    const messageTypes = await db
      .insert(MessageTypes)
      .values([GRANT, REVOKE, DEPOSIT, SEND].map(type => ({ type })))
      .returning();
    const messageTypeId = (type: string) => messageTypes.find(row => row.type === type)!.id;
    await db.insert(Messages).values([
      { height: 10, txIndex: 0, index: 0, typeId: messageTypeId(GRANT), body: GRANT_BODY },
      { height: 11, txIndex: 0, index: 0, typeId: messageTypeId(SEND), body: {} },
      { height: 11, txIndex: 0, index: 1, typeId: messageTypeId(DEPOSIT), body: { signer: GRANTEE } },
      { height: 11, txIndex: 1, index: 0, typeId: messageTypeId(DEPOSIT), body: { signer: GRANTEE } },
      { height: 11, txIndex: 2, index: 0, typeId: messageTypeId(DEPOSIT), body: { signer: GRANTEE } },
      { height: 12, txIndex: 0, index: 0, typeId: messageTypeId(SEND), body: {} },
      { height: 13, txIndex: 0, index: 0, typeId: messageTypeId(REVOKE), body: { granter: GRANTER, grantee: GRANTEE } }
    ]);

    const eventTypes = await db
      .insert(EventTypes)
      .values([GRANT_EVENT, REVOKE_EVENT, "coin_spent", "coin_received"].map(type => ({ type })))
      .returning();
    const eventTypeIds = (types: string[]) => eventTypes.filter(row => types.includes(row.type)).map(row => row.id);
    const logs: [number, string[], BlockEventLog["transactions"]][] = [
      [10, [GRANT_EVENT], [{ index: 0, events: [grantEvent(GRANT_EVENT, 0)] }]],
      [
        11,
        [GRANT_EVENT, "coin_spent", "coin_received"],
        [
          { index: 0, events: [coinEvent(0, "coin_spent", "spender", "500uact", 1), grantEvent(GRANT_EVENT, 1)] },
          { index: 1, events: [grantEvent(GRANT_EVENT, 0)] },
          { index: 2, events: [grantEvent(GRANT_EVENT, 0), coinEvent(1, "coin_received", "receiver", "200uact", 0)] }
        ]
      ],
      [12, ["coin_spent"], [{ index: 0, events: [coinEvent(0, "coin_spent", "spender", "9uact", 0)] }]],
      [13, [REVOKE_EVENT], [{ index: 0, events: [grantEvent(REVOKE_EVENT, 0)] }]]
    ];
    await db
      .insert(BlockEvents)
      .values(logs.map(([height, types, log]) => ({ height, typeIds: eventTypeIds(types), events: encodeEventLog({ block: [], transactions: log }) })));

    return { service: container.resolve(GrantChangesService), db };
  }

  function grantEvent(type: string, msgIndex: number): ExplorerEvent {
    return {
      index: 5,
      type,
      msgIndex,
      attributes: [
        ["granter", JSON.stringify(GRANTER)],
        ["grantee", JSON.stringify(GRANTEE)],
        ["msg_type_url", JSON.stringify(DEPOSIT)],
        ["msg_index", String(msgIndex)]
      ]
    };
  }

  function coinEvent(index: number, type: string, ownerKey: string, amount: string, msgIndex: number): ExplorerEvent {
    return {
      index,
      type,
      msgIndex,
      attributes: [
        [ownerKey, GRANTER],
        ["amount", amount],
        ["msg_index", String(msgIndex)]
      ]
    };
  }
});
