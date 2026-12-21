import { MsgExec } from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { TransactionEvent } from "@akashnetwork/database/dbSchemas/base";
import { faker } from "@faker-js/faker";
import { beforeAll, describe, expect, it } from "bun:test";
import { container } from "tsyringe";

import { CHAIN_DB } from "@src/chain";
import { OwnerFreezeRepository } from "./owner-freeze.repository";

import { createAkashAddress, createAkashMessage, createTransaction } from "@test/seeders";
import { ensureTransactionEventTables, indexBlock } from "@test/seeders/deployment-allowance-history.seeder";

const MSG_FREEZE = "/akash.hold.v1.MsgFreeze";
const WALLET_FROZEN_EVENT = "akash.hold.v1.EventPendingWalletAdded";

type IndexedMessage = { type: string; data?: Uint8Array };

describe(OwnerFreezeRepository.name, () => {
  beforeAll(async () => {
    await container.resolve(CHAIN_DB).authenticate();
    await ensureTransactionEventTables();
  });

  describe("countBetweenHeights", () => {
    it("counts the wallets frozen from the first height to the last one, both included", async () => {
      const { repository } = setup();
      const firstHeight = aHeight();
      const lastHeight = firstHeight + 900;
      await Promise.all([firstHeight - 1, firstHeight, firstHeight + 7, lastHeight, lastHeight + 1].map(height => indexTransaction({ height })));

      expect(await repository.countBetweenHeights({ firstHeight, lastHeight })).toBe(3);
    });

    it("counts each freeze of a block holding several", async () => {
      const { repository } = setup();
      const height = aHeight();
      await indexBlock(height);
      await Promise.all([indexTransaction({ height }), indexTransaction({ height })]);

      expect(await repository.countBetweenHeights({ firstHeight: height, lastHeight: height })).toBe(2);
    });

    it("counts a freeze a grantee executed for the wallet through authz", async () => {
      const { repository } = setup();
      const height = aHeight();
      await indexTransaction({ height, messages: [anExec([MSG_FREEZE])] });

      expect(await repository.countBetweenHeights({ firstHeight: height, lastHeight: height })).toBe(1);
    });

    it("counts each wallet one transaction froze", async () => {
      const { repository } = setup();
      const height = aHeight();
      await indexTransaction({ height, messages: [{ type: MSG_FREEZE }, anExec([MSG_FREEZE, MSG_FREEZE])], frozenWalletCount: 3 });

      expect(await repository.countBetweenHeights({ firstHeight: height, lastHeight: height })).toBe(3);
    });

    it("leaves out the transactions that froze no wallet", async () => {
      const { repository } = setup();
      const height = aHeight();
      await indexBlock(height);
      await Promise.all([
        indexTransaction({ height, messages: [{ type: "/cosmos.bank.v1beta1.MsgSend" }], frozenWalletCount: 0 }),
        indexTransaction({ height, messages: [anExec(["/cosmos.staking.v1beta1.MsgDelegate"])], frozenWalletCount: 0 })
      ]);

      expect(await repository.countBetweenHeights({ firstHeight: height, lastHeight: height })).toBe(0);
    });

    it("leaves out the freezes of a transaction that failed", async () => {
      const { repository } = setup();
      const height = aHeight();
      await indexTransaction({ height, hasProcessingError: true });

      expect(await repository.countBetweenHeights({ firstHeight: height, lastHeight: height })).toBe(0);
    });

    it("counts none when no wallet was frozen", async () => {
      const { repository } = setup();
      const height = aHeight();

      expect(await repository.countBetweenHeights({ firstHeight: height, lastHeight: height + 100 })).toBe(0);
    });
  });

  function setup() {
    return { repository: container.resolve(OwnerFreezeRepository) };
  }
});

let nextHeightRange = faker.number.int({ min: 1_000, max: 9_000 });

function aHeight() {
  nextHeightRange += 1;

  return nextHeightRange * 100_000;
}

function anExec(innerMessageTypes: string[]): IndexedMessage {
  const data = MsgExec.encode(
    MsgExec.fromPartial({
      grantee: createAkashAddress(),
      msgs: innerMessageTypes.map(typeUrl => ({ typeUrl, value: new TextEncoder().encode(createAkashAddress()) }))
    })
  ).finish();

  return { type: "/cosmos.authz.v1beta1.MsgExec", data };
}

async function indexTransaction(input: { height: number; messages?: IndexedMessage[]; frozenWalletCount?: number; hasProcessingError?: boolean }) {
  const messages = input.messages ?? [{ type: MSG_FREEZE }];

  await indexBlock(input.height);
  const transaction = await createTransaction({ height: input.height, hasProcessingError: input.hasProcessingError ?? false });
  await Promise.all(
    messages.map((message, index) =>
      createAkashMessage({ txId: transaction.id, height: input.height, index, type: message.type, data: message.data && Buffer.from(message.data) })
    )
  );
  await Promise.all(
    Array.from({ length: input.frozenWalletCount ?? 1 }, (_, index) =>
      TransactionEvent.create({ id: faker.string.uuid(), height: input.height, txId: transaction.id, index, type: WALLET_FROZEN_EVENT })
    )
  );
}
