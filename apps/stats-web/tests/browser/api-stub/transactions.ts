import { LATEST_BLOCK_TIME, LATEST_HEIGHT, SECONDS_PER_BLOCK, TRANSACTION_HASH } from "./chain";
import { historyDays } from "./history-days";

import type { ExplorerTransaction, MessageTypeCount, TransactionDaysPoint } from "@/services/explorer-api/explorer-api.service";

const SEND = "/cosmos.bank.v1beta1.MsgSend";
const CREATE_BID = "/akash.market.v1beta5.MsgCreateBid";
const VOTE = "/cosmos.gov.v1.MsgVote";
const TRANSACTION_COUNT = 60;

export const SEARCH_BOUNDARY = `${LATEST_HEIGHT - 40}-0`;

export const LISTED_TRANSACTIONS: ExplorerTransaction[] = Array.from({ length: TRANSACTION_COUNT }, (_, index) => {
  const type = index % 3 === 1 ? CREATE_BID : index % 10 === 5 ? VOTE : SEND;
  const hasFailed = index % 4 === 3;

  return {
    index: 0,
    hash: index === 0 ? TRANSACTION_HASH : index.toString(16).toUpperCase().padStart(64, "7A"),
    code: hasFailed ? 11 : 0,
    codespace: hasFailed ? "sdk" : null,
    error: hasFailed ? "out of gas" : null,
    gasUsed: 139_900,
    gasWanted: 186_156,
    fee: [{ denom: "uakt", amount: "4654" }],
    memo: null,
    messages: [{ index: 0, type, amount: type === SEND ? { denom: "uakt", amount: "2500000" } : null }],
    height: LATEST_HEIGHT - index,
    datetime: new Date(LATEST_BLOCK_TIME - index * SECONDS_PER_BLOCK * 1000).toISOString()
  };
});

const MESSAGE_TYPES: MessageTypeCount[] = [
  countOf(CREATE_BID, 600, 60),
  countOf(SEND, 500, 5),
  countOf("/akash.market.v1beta4.MsgCreateBid", 0, 0),
  countOf(VOTE, 20, 0)
];

export const TRANSACTION_RESPONSES = {
  "/explorer/v1/transactions": listTransactions,
  "/explorer/v1/message-types": { data: MESSAGE_TYPES },
  "/explorer/v1/transaction-days": listTransactionDays
};

function listTransactions(searchParams: URLSearchParams) {
  const before = searchParams.get("before");
  const limit = Number(searchParams.get("limit"));
  const [type, result, from, to] = ["type", "result", "from", "to"].map(name => searchParams.get(name));
  const matches = LISTED_TRANSACTIONS.filter(
    ({ height, code, messages, datetime }) =>
      (!before || height < Number(before.split("-")[0])) &&
      (!type || messages.some(message => message.type.endsWith(`.${type}`))) &&
      (!result || (result === "failed") === (code !== 0)) &&
      (!from || datetime >= from) &&
      (!to || datetime < to)
  );

  if (type === "MsgVote" && result === "failed") {
    return before ? { data: LISTED_TRANSACTIONS.slice(-1), nextCursor: null } : { data: [], nextCursor: SEARCH_BOUNDARY };
  }

  const page = matches.slice(0, limit);
  return { data: page, nextCursor: matches.length > limit ? `${page[limit - 1].height}-0` : null };
}

function listTransactionDays(searchParams: URLSearchParams): { data: { startsOn: string; points: TransactionDaysPoint[] } } {
  const points = historyDays(searchParams).map(({ day, daysAgo }) => ({
    day,
    dayCount: 2,
    transactionCount: 98_000 - daysAgo * 1_000,
    failedCount: 4_900,
    gasUsed: 1,
    gasWanted: 2,
    fees: [{ denom: "uakt", amount: "980000000" }]
  }));

  return { data: { startsOn: "2021-03-08", points } };
}

function countOf(type: string, recentTransactionCount: number, recentFailedCount: number): MessageTypeCount {
  return { type, transactionCount: 10_000, failedCount: 100, recentTransactionCount, recentFailedCount };
}
