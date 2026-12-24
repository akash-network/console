import { EXCHANGE } from "./accounts";
import { FAILED_TRANSACTION_HASH } from "./blocks";
import { LATEST_BLOCK_TIME, LATEST_HEIGHT, SECONDS_PER_BLOCK, TRANSACTION_HASH } from "./chain";
import { historyDays } from "./history-days";

import type { ExplorerTransaction, ExplorerTransactionDetail, MessageTypeCount, TransactionDaysPoint } from "@/services/explorer-api/explorer-api.service";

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

const [SENDER, RECIPIENT, FEE_GRANTER] = [EXCHANGE, "akash1qvsus5qg8yhre7k2c78xkkw4nvqqgev7gv6gj6", "akash1granter00000000000000000000000000fees"];
const OWNER = "akash1owner000000000000000000000000000owner";
const PROVIDER = "akash1provider0000000000000000000000provid";

export const DEPOSIT_COUNT = 25;
export const LONG_TRANSACTION_HASH = hashFrom("10");
export const UNREADABLE_TRANSACTION_HASH = hashFrom("20");
export const ARRIVAL_TRANSACTION_HASH = hashFrom("30");

const SEND_TRANSACTION: ExplorerTransactionDetail = {
  ...LISTED_TRANSACTIONS[0],
  memo: "akash console",
  feePayer: SENDER,
  feeGranter: FEE_GRANTER,
  timeoutHeight: String(LATEST_HEIGHT + 100),
  signers: [{ address: SENDER, sequence: "7", multisig: { threshold: 2, members: [OWNER, PROVIDER, RECIPIENT] } }],
  messages: [messageOf(0, SEND, { from_address: SENDER, to_address: RECIPIENT, amount: [{ denom: "uakt", amount: "2500000" }] })],
  events: Array.from({ length: 21 }, (_, index) => ({
    index,
    type: index === 0 ? "transfer" : "message",
    msgIndex: 0,
    attributes: [
      ["recipient", RECIPIENT],
      ["amount", "2500000uakt"]
    ]
  }))
};

const FAILED_TRANSACTION: ExplorerTransactionDetail = {
  ...SEND_TRANSACTION,
  hash: FAILED_TRANSACTION_HASH,
  code: 12,
  codespace: "market",
  error: "failed to execute message; message index: 1: bid not open",
  memo: null,
  feeGranter: null,
  timeoutHeight: "18446744073709551615",
  signers: [{ address: OWNER, sequence: "3" }],
  events: [],
  messages: [
    messageOf(0, "/akash.deployment.v1beta4.MsgCreateDeployment", {
      id: { owner: OWNER, dseq: "1797993611466" },
      groups: [{ name: "westcoast", resources: [{ resource: { cpu: { units: { val: "8000" } }, memory: { quantity: { val: "17179869184" } } }, count: 1 }] }],
      deposit: { amount: { denom: "uact", amount: "500000" }, sources: ["grant"] }
    }),
    messageOf(1, "/akash.market.v1beta5.MsgCreateLease", { bid_id: { owner: OWNER, dseq: "1797993611466", gseq: 1, oseq: 1, provider: PROVIDER } })
  ]
};

const LONG_TRANSACTION: ExplorerTransactionDetail = {
  ...SEND_TRANSACTION,
  hash: LONG_TRANSACTION_HASH,
  events: [],
  messages: Array.from({ length: DEPOSIT_COUNT }, (_, index) =>
    messageOf(index, "/cosmos.gov.v1.MsgDeposit", { proposal_id: "354", depositor: SENDER, amount: [{ denom: "uakt", amount: "1000000" }] })
  )
};

const UNREADABLE_TRANSACTION: ExplorerTransactionDetail = {
  ...SEND_TRANSACTION,
  hash: UNREADABLE_TRANSACTION_HASH,
  events: [],
  messages: [
    messageOf(0, "/cosmos.authz.v1beta1.MsgExec", {
      grantee: OWNER,
      msgs: [
        {
          type_url: "/cosmos.staking.v1beta1.MsgDelegate",
          value: "Cg==",
          decoded: { delegator_address: SENDER, validator_address: "akashvaloper1cirrus", amount: { denom: "uakt", amount: "1055002" } }
        },
        { type_url: "/akash.next.v1.MsgSomethingNew", value: "Cg==", decoded: null }
      ]
    }),
    messageOf(1, "/akash.next.v1.MsgSomethingNew", { requested_speed: "fast" }),
    messageOf(2, "/cosmwasm.wasm.v1.MsgExecuteContract", null)
  ]
};

const ARRIVAL_TRANSACTION: ExplorerTransactionDetail = {
  ...SEND_TRANSACTION,
  hash: ARRIVAL_TRANSACTION_HASH,
  messages: [arrivalOf(0, "transfer/channel-0/uatom"), arrivalOf(1, "uakt")],
  events: [0, 1].flatMap(msgIndex => [
    { index: msgIndex * 2, type: "recv_packet", msgIndex, attributes: [] },
    { index: msgIndex * 2 + 1, type: "fungible_token_packet", msgIndex, attributes: [["success", "true"]] }
  ])
};

export const TRANSACTION_RESPONSES = {
  ...Object.fromEntries(
    [SEND_TRANSACTION, FAILED_TRANSACTION, LONG_TRANSACTION, UNREADABLE_TRANSACTION, ARRIVAL_TRANSACTION].map(transaction => [
      `/explorer/v1/transactions/${transaction.hash}`,
      { data: transaction }
    ])
  ),
  "/explorer/v1/transactions": listTransactions,
  "/explorer/v1/message-types": { data: MESSAGE_TYPES },
  "/explorer/v1/transaction-days": listTransactionDays
};

function messageOf(index: number, type: string, data: object | null): ExplorerTransactionDetail["messages"][number] {
  return { index, type, amount: null, data, relatedDeployment: null };
}

function arrivalOf(index: number, denom: string) {
  const transfer = { denom, amount: "2500000", sender: "osmo1sender", receiver: RECIPIENT };
  const packet = {
    source_port: "transfer",
    source_channel: "channel-1",
    destination_port: "transfer",
    destination_channel: "channel-9",
    data: Buffer.from(JSON.stringify(transfer)).toString("base64")
  };

  return messageOf(index, "/ibc.core.channel.v1.MsgRecvPacket", { signer: OWNER, packet });
}

function hashFrom(start: string) {
  return start.padEnd(64, "0");
}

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
