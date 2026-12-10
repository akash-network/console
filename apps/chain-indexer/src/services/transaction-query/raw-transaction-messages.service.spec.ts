import { toBase64 } from "@cosmjs/encoding";
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx";
import { TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { RpcBlockResult } from "@src/rpc/rpc-types";
import { RawTransactionMessagesService } from "@src/services/transaction-query/raw-transaction-messages.service";

const MSG_SEND_TYPE = "/cosmos.bank.v1beta1.MsgSend";

describe(RawTransactionMessagesService.name, () => {
  it("reads the messages of the transaction at that position in the block", async () => {
    const first = encodeSend("akash1first");
    const second = encodeSend("akash1second");
    const { service, pool } = setup({ transactions: [buildTransaction([first]), buildTransaction([second, first])] });

    const messages = await service.read(42, 1);

    expect(pool.getBlock).toHaveBeenCalledWith(42);
    expect(messages).toEqual([
      { typeUrl: MSG_SEND_TYPE, value: second },
      { typeUrl: MSG_SEND_TYPE, value: first }
    ]);
  });

  it("returns null when the block holds no transaction at that position", async () => {
    const { service, logger } = setup({ transactions: [buildTransaction([encodeSend("akash1first")])] });

    expect(await service.read(42, 1)).toBeNull();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("returns null and logs when no node serves the block", async () => {
    const failure = new Error("height is not available");
    const { service, logger } = setup({ failure });

    expect(await service.read(42, 0)).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith({ event: "RAW_TRANSACTION_UNAVAILABLE", height: 42, txIndex: 0, error: failure });
  });

  it("returns null and logs when the stored transaction bytes cannot be decoded", async () => {
    const { service, logger } = setup({ transactions: [toBase64(new Uint8Array([0xff, 0xff, 0xff]))] });

    expect(await service.read(42, 0)).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "RAW_TRANSACTION_UNAVAILABLE", height: 42, txIndex: 0 }));
  });

  function buildBlock(transactions: string[]): RpcBlockResult {
    return {
      block_id: { hash: "AA" },
      block: { header: { height: "42", time: "2026-08-11T00:00:00Z", proposer_address: "PROPOSER" }, data: { txs: transactions } }
    };
  }

  function encodeSend(fromAddress: string): Uint8Array {
    return MsgSend.encode(MsgSend.fromPartial({ fromAddress, toAddress: "akash1to", amount: [{ denom: "uakt", amount: "1" }] })).finish();
  }

  function buildTransaction(messageValues: Uint8Array[]): string {
    const bodyBytes = TxBody.encode(TxBody.fromPartial({ messages: messageValues.map(value => ({ typeUrl: MSG_SEND_TYPE, value })) })).finish();
    return toBase64(TxRaw.encode(TxRaw.fromPartial({ bodyBytes, authInfoBytes: new Uint8Array(), signatures: [] })).finish());
  }

  function setup(input: { transactions?: string[]; failure?: Error }) {
    const pool = mock<RpcClientPool>();
    const logger = mock<LoggerService>();
    if (input.failure) {
      pool.getBlock.mockRejectedValue(input.failure);
    } else {
      pool.getBlock.mockResolvedValue(buildBlock(input.transactions ?? []));
    }
    return { service: new RawTransactionMessagesService(pool, logger), pool, logger };
  }
});
