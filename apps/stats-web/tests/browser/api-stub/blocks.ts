import { LATEST_BLOCK_TIME, LATEST_HEIGHT, PROPOSER, SECONDS_PER_BLOCK, TRANSACTION_HASH } from "./chain";

import type { BlockSignatureList, BlockSigner, BlockStats, ExplorerBlock, ListedBlock } from "@/services/explorer-api/explorer-api.service";

const EXPLORER_PROPOSER = { ...PROPOSER, address: "1F2E3D4C5B6A79880011223344556677889900AA", accountAddress: PROPOSER.address, avatarUrl: null };

export const EMPTY_BLOCK_HEIGHT = LATEST_HEIGHT - 1;
export const FAILED_TRANSACTION_HASH = "FA11ED50DFFACDCD333BD2F9EC55FD420C06575AB55BAA1527AE42690DB9BAD0";

const NO_SIGNATURES = { signed: [], votedNil: [], missed: [], unidentifiedMissedCount: 0 };

export const RECORDED_SIGNATURES: BlockSignatureList = {
  status: "recorded",
  signed: [signerOf("Aurora Validators"), signerOf("Borealis"), signerOf("Cirrus")],
  votedNil: [signerOf("Drizzle")],
  missed: [signerOf("Eclipse"), { hexAddress: "9A8B7C6D5E4F30211122334455667788990011BB", operatorAddress: null, moniker: null, avatarUrl: null }],
  unidentifiedMissedCount: 1
};

const STATS: NonNullable<BlockStats> = {
  latestHeight: LATEST_HEIGHT,
  latestDatetime: new Date(LATEST_BLOCK_TIME).toISOString(),
  blockCount: 14_678,
  transactionCount: 59_262,
  averageBlockSeconds: 5.8859
};

export const LATEST_EXPLORER_BLOCK = blockOf(LATEST_HEIGHT, transactionsOfLatestBlock());

export const BLOCK_RESPONSES = {
  "/explorer/v1/block-stats": { data: STATS },
  "/explorer/v1/blocks": (searchParams: URLSearchParams) => ({
    data: listBlocksFrom(Number(searchParams.get("before") ?? LATEST_HEIGHT + 1) - 1, Number(searchParams.get("limit")))
  }),
  [`/explorer/v1/blocks/${LATEST_HEIGHT}`]: { data: LATEST_EXPLORER_BLOCK },
  [`/explorer/v1/blocks/${LATEST_HEIGHT}/signatures`]: { data: { status: "pending", ...NO_SIGNATURES } satisfies BlockSignatureList },
  [`/explorer/v1/blocks/${EMPTY_BLOCK_HEIGHT}`]: { data: blockOf(EMPTY_BLOCK_HEIGHT, []) },
  [`/explorer/v1/blocks/${EMPTY_BLOCK_HEIGHT}/signatures`]: { data: RECORDED_SIGNATURES },
  "/explorer/v1/blocks/1": { data: { ...blockOf(1, []), parentHash: null } },
  "/explorer/v1/blocks/1/signatures": { data: { status: "not_kept", ...NO_SIGNATURES } satisfies BlockSignatureList }
};

export function listBlocksFrom(newestHeight: number, limit: number): ListedBlock[] {
  return Array.from({ length: Math.min(limit, newestHeight) }, (_, index) => {
    const { transactions, parentHash: _parentHash, ...block } = blockOf(newestHeight - index, []);

    return { ...block, transactionCount: transactions.length, totalTransactionCount: 46_894_994 };
  });
}

function blockOf(height: number, transactions: ExplorerBlock["transactions"]): ExplorerBlock {
  return {
    height,
    datetime: new Date(LATEST_BLOCK_TIME - (LATEST_HEIGHT - height) * SECONDS_PER_BLOCK * 1000).toISOString(),
    hash: hashOf(height),
    parentHash: hashOf(height - 1),
    proposer: EXPLORER_PROPOSER,
    transactionCount: transactions.length,
    transactions
  };
}

export function hashOf(height: number) {
  return height.toString(16).toUpperCase().padStart(64, "B10C");
}

function transactionsOfLatestBlock(): ExplorerBlock["transactions"] {
  const send = { type: "/cosmos.bank.v1beta1.MsgSend", amount: { denom: "uakt", amount: "2500000" } };

  return [
    {
      index: 0,
      hash: TRANSACTION_HASH,
      code: 0,
      error: null,
      gasUsed: 139_900,
      gasWanted: 186_156,
      fee: [{ denom: "uakt", amount: "4654" }],
      memo: null,
      messages: [
        { ...send, index: 0 },
        { ...send, index: 1 }
      ]
    },
    {
      index: 1,
      hash: FAILED_TRANSACTION_HASH,
      code: 11,
      error: "out of gas",
      gasUsed: 60_100,
      gasWanted: 60_000,
      fee: [{ denom: "uakt", amount: "1500" }],
      memo: null,
      messages: [{ index: 0, type: "/akash.market.v1beta5.MsgCreateBid", amount: null }]
    }
  ];
}

function signerOf(moniker: string): BlockSigner {
  const slug = moniker.toLowerCase().replaceAll(" ", "");

  return { hexAddress: `HEX${slug.toUpperCase()}`, operatorAddress: `akashvaloper1${slug}`, moniker, avatarUrl: null };
}
