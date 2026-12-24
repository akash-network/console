import { describe, expect, it } from "vitest";

import type { SummaryPart } from "./messageSummary";
import { describeFailure, describeMessage, findFailedMessage, listExecutedMessages } from "./messageSummary";

const [A, B, PROVIDER, CONTRACT] = ["akash1a", "akash1b", "akash1provider", "akash1contract"];
const [VALIDATOR, OTHER_VALIDATOR] = ["akashvaloper1v", "akashvaloper1w"];
const COIN = { denom: "uakt", amount: "25" };
const ID = { owner: A, dseq: "42", gseq: 2 };
const LEASE = { ...ID, provider: PROVIDER };
const SENT = { denom: "uakt", amount: "25", sender: A, receiver: "osmo1b" };
const ARRIVED = { denom: "transfer/channel-1/uakt", amount: "25", sender: "osmo1b", receiver: A };

type Case = [name: string, data: object, sentence: string];

describe(describeMessage.name, () => {
  it.each<Case>([
    ["MsgSend", { fromAddress: A, toAddress: B, amount: [COIN, { denom: "uact", amount: "3" }] }, "@akash1a sends 25uakt+3uact to @akash1b"],
    ["MsgMultiSend", { inputs: [{ address: A, coins: [COIN] }], outputs: [{ address: B }] }, "@akash1a sends 25uakt to @akash1b"],
    ["MsgMultiSend", { inputs: [{ address: A, coins: [COIN] }], outputs: [{ address: B }, { address: A }] }, "@akash1a sends 25uakt to 2 accounts"],
    [
      "MsgCreateVestingAccount",
      { fromAddress: A, toAddress: B, amount: [COIN], endTime: "1699228800" },
      "@akash1a gives @akash1b 25uakt that unlocks until Nov 6, 2023"
    ],
    ["MsgDelegate", { delegatorAddress: A, validatorAddress: VALIDATOR, amount: COIN }, "@akash1a stakes 25uakt with %akashvaloper1v"],
    ["MsgUndelegate", { delegatorAddress: A, validatorAddress: VALIDATOR, amount: COIN }, "@akash1a unstakes 25uakt from %akashvaloper1v"],
    [
      "MsgBeginRedelegate",
      { delegatorAddress: A, validatorSrcAddress: VALIDATOR, validatorDstAddress: OTHER_VALIDATOR, amount: COIN },
      "@akash1a moves 25uakt of stake from %akashvaloper1v to %akashvaloper1w"
    ],
    [
      "MsgCancelUnbondingDelegation",
      { delegatorAddress: A, validatorAddress: VALIDATOR, amount: COIN },
      "@akash1a stops unstaking 25uakt and stakes it with %akashvaloper1v again"
    ],
    [
      "MsgCreateValidator",
      { validatorAddress: VALIDATOR, description: { moniker: "Oldcat" }, value: COIN },
      "%akashvaloper1v starts as a validator named “Oldcat” with 25uakt of stake"
    ],
    ["MsgEditValidator", { validatorAddress: VALIDATOR }, "%akashvaloper1v changes its details"],
    ["MsgEditValidator", { validatorAddress: VALIDATOR, commissionRate: "0.1" }, "%akashvaloper1v changes its commission or details"],
    ["MsgUnjail", { validatorAddr: VALIDATOR }, "%akashvaloper1v asks to validate again after being jailed"],
    ["MsgWithdrawDelegatorReward", { delegatorAddress: A, validatorAddress: VALIDATOR }, "@akash1a claims staking rewards from %akashvaloper1v"],
    ["MsgWithdrawValidatorCommission", { validatorAddress: VALIDATOR }, "%akashvaloper1v claims its commission"],
    ["MsgSetWithdrawAddress", { delegatorAddress: A, withdrawAddress: B }, "@akash1a has its staking rewards paid to @akash1b"],
    ["MsgFundCommunityPool", { depositor: A, amount: [COIN] }, "@akash1a gives 25uakt to the community pool"],
    [
      "MsgDepositValidatorRewardsPool",
      { depositor: A, validatorAddress: VALIDATOR, amount: [COIN] },
      "@akash1a adds 25uakt to the rewards that %akashvaloper1v shares out"
    ],
    ["MsgVote", { voter: A, proposalId: "354", option: "VOTE_OPTION_NO_WITH_VETO" }, "@akash1a votes No with veto on proposal#354"],
    ["MsgDeposit", { depositor: A, proposalId: "354", amount: [COIN] }, "@akash1a deposits 25uakt on proposal#354"],
    ["MsgSubmitProposal", { proposer: A, title: "Upgrade" }, "@akash1a submits “Upgrade”"],
    ["MsgSubmitProposal", { proposer: A, content: { decoded: { title: "Spend" } } }, "@akash1a submits “Spend”"],
    [
      "MsgGrantAllowance",
      { granter: A, grantee: B, allowance: { typeUrl: "/x.BasicAllowance", decoded: { spendLimit: [COIN] } } },
      "@akash1a pays the transaction fees of @akash1b, up to 25uakt"
    ],
    [
      "MsgGrantAllowance",
      { granter: A, grantee: B, allowance: { typeUrl: "/x.PeriodicAllowance", decoded: { basic: { spendLimit: [COIN] } } } },
      "@akash1a pays the transaction fees of @akash1b, up to 25uakt"
    ],
    ["MsgGrantAllowance", { granter: A, grantee: B }, "@akash1a pays the transaction fees of @akash1b"],
    ["MsgRevokeAllowance", { granter: A, grantee: B }, "@akash1a stops paying the transaction fees of @akash1b"],
    [
      "MsgGrant",
      { granter: A, grantee: B, grant: { authorization: { typeUrl: "/akash.escrow.v1.DepositAuthorization" }, expiration: "2027-01-22T01:14:43Z" } },
      "@akash1a lets @akash1b act for it: deposit, until Jan 22, 2027"
    ],
    [
      "MsgGrant",
      { granter: A, grantee: B, grant: { authorization: { typeUrl: "/x.GenericAuthorization", decoded: { msg: "/cosmos.gov.v1.MsgVote" } } } },
      "@akash1a lets @akash1b act for it: vote"
    ],
    ["MsgRevoke", { granter: A, grantee: B, msgTypeUrl: "/akash.escrow.v1.MsgAccountDeposit" }, "@akash1a no longer lets @akash1b act for it: account deposit"],
    ["MsgExec", { grantee: A, msgs: [] }, "@akash1a uses the permission it was given to do the following"],
    ["MsgCreateDeployment", { id: ID, deposit: COIN }, "@akash1a creates #akash1a/42 with a deposit of 25uakt"],
    ["MsgCreateDeployment", { id: ID, deposit: { amount: COIN, sources: ["grant"] } }, "@akash1a creates #akash1a/42 with a deposit of 25uakt"],
    ["MsgCreateDeployment", { id: ID }, "@akash1a creates #akash1a/42"],
    ["MsgUpdateDeployment", { id: ID }, "@akash1a updates #akash1a/42"],
    ["MsgCloseDeployment", { id: ID }, "@akash1a closes #akash1a/42"],
    ["MsgDepositDeployment", { id: ID, amount: COIN, depositor: B }, "@akash1b adds 25uakt to #akash1a/42"],
    ["MsgDepositDeployment", { id: ID, amount: COIN }, "@akash1a adds 25uakt to #akash1a/42"],
    ["MsgAccountDeposit", { signer: B, id: { scope: "deployment", xid: "akash1a/42" }, deposit: { amount: COIN } }, "@akash1b adds 25uakt to #akash1a/42"],
    ["MsgCloseGroup", { id: ID }, "@akash1a closes group 2 of #akash1a/42"],
    ["MsgPauseGroup", { id: ID }, "@akash1a pauses group 2 of #akash1a/42"],
    ["MsgStartGroup", { id: ID }, "@akash1a starts group 2 of #akash1a/42"],
    ["MsgCreateBid", { id: LEASE, price: COIN }, "@akash1provider offers to run #akash1a/42 for 25uakt per block"],
    ["MsgCreateBid", { order: ID, provider: PROVIDER, price: COIN }, "@akash1provider offers to run #akash1a/42 for 25uakt per block"],
    ["MsgCloseBid", { bidId: LEASE }, "@akash1provider closes its bid on #akash1a/42"],
    ["MsgCreateLease", { bidId: LEASE }, "@akash1a accepts the bid of @akash1provider on #akash1a/42"],
    ["MsgCloseLease", { id: LEASE }, "@akash1a ends its lease with @akash1provider on #akash1a/42"],
    ["MsgCloseLease", { leaseId: LEASE }, "@akash1a ends its lease with @akash1provider on #akash1a/42"],
    ["MsgWithdrawLease", { bidId: LEASE }, "@akash1provider collects what it earned from #akash1a/42"],
    ["MsgLeaseStartReclaim", { id: LEASE }, "@akash1provider starts to take back the resources of #akash1a/42"],
    ["MsgCreateProvider", { owner: A, hostUri: "https://p:8443" }, "@akash1a registers as a provider at `https://p:8443`"],
    ["MsgUpdateProvider", { owner: A, hostUri: "https://p:8443" }, "@akash1a updates its provider at `https://p:8443`"],
    ["MsgDeleteProvider", { owner: A }, "@akash1a removes its provider"],
    ["MsgSignProviderAttributes", { auditor: A, owner: PROVIDER }, "@akash1a vouches for the attributes of the provider @akash1provider"],
    ["MsgDeleteProviderAttributes", { auditor: A, owner: PROVIDER }, "@akash1a no longer vouches for the attributes of the provider @akash1provider"],
    ["MsgCreateCertificate", { owner: A }, "@akash1a registers a certificate for reaching its deployments or provider"],
    ["MsgRevokeCertificate", { id: { owner: A } }, "@akash1a revokes one of its certificates"],
    ["MsgMintACT", { owner: A, coinsToBurn: COIN }, "@akash1a exchanges 25uakt for ACT"],
    ["MsgBurnACT", { owner: A, coinsToBurn: { denom: "uact", amount: "25" } }, "@akash1a exchanges 25uact for AKT"],
    ["MsgBurnMint", { owner: A, coinsToBurn: COIN, denomToMint: "uact" }, "@akash1a exchanges 25uakt for ACT"],
    ["MsgAddPriceEntry", { signer: A, price: "0.53", id: { denom: "uakt", baseDenom: "usd" } }, "@akash1a reports a price of 0.53 usd for AKT"],
    ["MsgAddPriceEntry", { signer: A, price: "0.53", id: { denom: "other", baseDenom: "usd" } }, "@akash1a reports a price of 0.53 usd for other"],
    ["MsgSink", { sender: A, amount: COIN, dest: "B6FF" }, "@akash1a moves 25uakt to Solana, to `B6FF`"],
    [
      "MsgReportOutcome",
      { reporter: A, id: { owner: B }, observation: { outcome: "OUTCOME_MINTED" } },
      "@akash1a reports how the move to Solana by @akash1b went: minted"
    ],
    ["MsgFreeze", { address: A }, "@akash1a freezes its wallet for good, so its AKT can never move again"],
    [
      "MsgExecuteContract",
      { sender: A, contract: CONTRACT, msg: base64({ update_price_feed: { vaa: "" } }) },
      "@akash1a calls `update_price_feed` of the contract @akash1contract"
    ],
    ["MsgExecuteContract", { sender: A, contract: CONTRACT, msg: "" }, "@akash1a calls the contract @akash1contract"],
    ["MsgTransfer", { sender: A, receiver: "osmo1b", token: COIN, sourceChannel: "channel-9" }, "@akash1a sends 25uakt to `osmo1b` on chain#9"],
    ["MsgTransfer", { sender: A, receiver: "osmo1b", token: COIN, sourceChannel: "08-wasm-1" }, "@akash1a sends 25uakt to `osmo1b` on another chain"],
    ["MsgCreateClient", { signer: A }, "@akash1a starts to keep track of another chain"],
    ["MsgUpdateClient", { signer: A, clientId: "07-tendermint-95" }, "@akash1a brings what Akash knows of another chain up to date, through 07-tendermint-95"],
    ["MsgUpgradeClient", { signer: A, clientId: "07-tendermint-95" }, "@akash1a follows the upgrade of another chain, through 07-tendermint-95"],
    ["MsgConnectionOpenInit", { signer: A }, "@akash1a takes a step to open a connection with another chain"],
    ["MsgConnectionOpenTry", { signer: A }, "@akash1a takes a step to open a connection with another chain"],
    ["MsgConnectionOpenAck", { signer: A, connectionId: "connection-1" }, "@akash1a takes a step to open connection-1, a connection with another chain"],
    ["MsgConnectionOpenConfirm", { signer: A, connectionId: "connection-1" }, "@akash1a takes a step to open connection-1, a connection with another chain"],
    ["MsgChannelOpenInit", { signer: A }, "@akash1a takes a step to open a channel with another chain"],
    ["MsgChannelOpenTry", { signer: A }, "@akash1a takes a step to open a channel with another chain"],
    ["MsgChannelOpenAck", { signer: A, channelId: "channel-9" }, "@akash1a takes a step to open channel-9, a channel with another chain"],
    ["MsgChannelOpenConfirm", { signer: A, channelId: "channel-9" }, "@akash1a takes a step to open channel-9, a channel with another chain"]
  ])("puts %s in words", (name, data, sentence) => {
    expect(write(describeMessage({ type: `/module.v1.${name}`, data }))).toBe(sentence);
  });

  it("adds the rewards and the proposal number that only the events tell", () => {
    const claim = { delegatorAddress: A, validatorAddress: VALIDATOR };

    expect(
      write(
        describeMessage({ type: "/x.MsgWithdrawDelegatorReward", data: claim }, [
          event("transfer", "amount", "7uakt"),
          event("withdraw_rewards", "amount", "25uakt,3uact")
        ])
      )
    ).toBe("@akash1a claims 25uakt+3uact of staking rewards from %akashvaloper1v");
    expect(write(describeMessage({ type: "/x.MsgWithdrawDelegatorReward", data: claim }, [event("withdraw_rewards", "amount", "")]))).toBe(
      "@akash1a claims staking rewards from %akashvaloper1v"
    );
    expect(write(describeMessage({ type: "/x.MsgWithdrawValidatorCommission", data: claim }, [event("withdraw_commission", "amount", "25uakt")]))).toBe(
      "%akashvaloper1v claims 25uakt of its commission"
    );
    expect(
      write(describeMessage({ type: "/x.MsgSubmitProposal", data: { proposer: A, title: "Upgrade" } }, [event("submit_proposal", "proposal_id", "354")]))
    ).toBe("@akash1a submits proposal#354, “Upgrade”");
  });

  describe("for a transfer between chains", () => {
    const delivered = [event("recv_packet", "packet_sequence", "1"), event("fungible_token_packet", "success", "true")];
    const refused = [event("recv_packet", "packet_sequence", "1"), event("fungible_token_packet", "success", "false")];
    const confirmed = [event("acknowledge_packet", "packet_sequence", "1"), event("fungible_token_packet", "module", "transfer")];
    const expired = [event("timeout_packet", "packet_sequence", "1"), event("timeout", "module", "transfer")];

    it("says how it ended", () => {
      expect(receive(ARRIVED, delivered)).toBe("@akash1b delivers 25uakt from `osmo1b` on chain#9 to @akash1a");
      expect(receive(ARRIVED, refused)).toBe("@akash1b brings 25uakt from `osmo1b` on chain#9 to @akash1a, but Akash refused it");
      expect(confirm(SENT, { result: "AQ==" }, confirmed)).toBe("@akash1b confirms that chain#9 received 25uakt from @akash1a to `osmo1b`");
      expect(confirm(SENT, { error: "no" }, confirmed)).toBe("@akash1b confirms that chain#9 refused 25uakt from @akash1a to `osmo1b`");
      expect(timeOut(SENT, expired)).toBe("@akash1b returns 25uakt to @akash1a, as the transfer to `osmo1b` on chain#9 took too long");
    });

    it("repeats nothing a packet says that the chain did not act on", () => {
      const relayed = "@akash1b passes on news from another chain";

      expect(receive(ARRIVED, [])).toBe(relayed);
      expect(receive(ARRIVED, delivered.slice(0, 1))).toBe(relayed);
      expect(receive(ARRIVED, delivered.slice(1))).toBe(relayed);
      expect(confirm(SENT, { result: "AQ==" }, [])).toBe(relayed);
      expect(timeOut(SENT, [])).toBe(relayed);
      for (const position of [0, 1]) {
        expect(confirm(SENT, { result: "AQ==" }, [confirmed[position]])).toBe(relayed);
        expect(timeOut(SENT, [expired[position]])).toBe(relayed);
      }
      expect(receive({ ...ARRIVED, amount: "all" }, delivered)).toBe(relayed);
      expect(confirm({ ...SENT, denom: "" }, {}, confirmed)).toBe(relayed);
      expect(timeOut({}, expired)).toBe(relayed);
    });

    it("does not take a contract's packet for a transfer", () => {
      const relayed = "@akash1b passes on news from another chain";

      expect(receive(ARRIVED, delivered, "wasm.akash1contract")).toBe(relayed);
      expect(confirm(SENT, { result: "AQ==" }, confirmed, "wasm.akash1contract")).toBe(relayed);
      expect(timeOut(SENT, expired, "wasm.akash1contract")).toBe(relayed);
    });

    it("does not pass another chain's token off as one of Akash's", () => {
      const receivedAs = (denom: string) => receive({ ...ARRIVED, denom }, delivered);

      expect(receivedAs("uakt")).toBe("@akash1b delivers 25 of token `transfer/channel-9/uakt` from `osmo1b` on chain#9 to @akash1a");
      expect(receivedAs("transfer/channel-7/uakt")).toContain("25 of token `transfer/channel-9/transfer/channel-7/uakt`");
      expect(confirm({ ...SENT, denom: "transfer/channel-9/uakt" }, {}, confirmed)).toContain("25 of token `transfer/channel-9/uakt`");
    });

    it("knows a token of another chain that comes back by the path it had on Akash", () => {
      const denom = "transfer/channel-1/transfer/channel-3/uosmo";

      expect(receive({ ...ARRIVED, denom }, delivered)).toContain("25 of token `transfer/channel-3/uosmo`");
    });

    it("does not pass an address on chain#9 off as an account on Akash", () => {
      expect(receive({ ...ARRIVED, sender: A }, delivered)).toContain("from `akash1a` on chain#9");
      expect(confirm({ ...SENT, receiver: A }, {}, confirmed)).toContain("to `akash1a`");
      expect(timeOut({ ...SENT, receiver: A }, expired)).toContain("the transfer to `akash1a`");
      expect(receive({ ...ARRIVED, receiver: "pfm" }, delivered)).toContain("to `pfm`");
    });

    function receive(transfer: object, events: ReturnType<typeof event>[], destinationPort = "transfer") {
      const packet = { destinationPort, destinationChannel: "channel-9", sourcePort: "transfer", sourceChannel: "channel-1", data: base64(transfer) };
      return write(describeMessage({ type: "/x.MsgRecvPacket", data: { signer: B, packet } }, events));
    }

    function confirm(transfer: object, acknowledgement: object, events: ReturnType<typeof event>[], sourcePort = "transfer") {
      const data = { signer: B, packet: { sourcePort, sourceChannel: "channel-9", data: base64(transfer) }, acknowledgement: base64(acknowledgement) };
      return write(describeMessage({ type: "/x.MsgAcknowledgement", data }, events));
    }

    function timeOut(transfer: object, events: ReturnType<typeof event>[], sourcePort = "transfer") {
      return write(
        describeMessage({ type: "/x.MsgTimeout", data: { signer: B, packet: { sourcePort, sourceChannel: "channel-9", data: base64(transfer) } } }, events)
      );
    }
  });

  it("shortens a long provider address", () => {
    expect(write(describeMessage({ type: "/x.MsgCreateProvider", data: { owner: A, hostUri: "h".repeat(200) } }))).toBe(
      `@akash1a registers as a provider at \`${"h".repeat(120)}…\``
    );
  });

  it("shortens a long proposal title", () => {
    expect(write(describeMessage({ type: "/x.MsgSubmitProposal", data: { proposer: A, title: "t".repeat(121) } }))).toBe(
      `@akash1a submits “${"t".repeat(120)}…”`
    );
    expect(write(describeMessage({ type: "/x.MsgSubmitProposal", data: { proposer: A, title: "t".repeat(120) } }))).toBe(
      `@akash1a submits “${"t".repeat(120)}”`
    );
  });

  it.each<[string, unknown]>([
    ["MsgNew", { owner: A }],
    ["constructor", { owner: A }],
    ["MsgSend", null],
    ["MsgSend", { fromAddress: A, toAddress: "osmo1b", amount: [COIN] }],
    ["MsgSend", { fromAddress: A, toAddress: B, amount: [] }],
    ["MsgSend", { fromAddress: A, toAddress: B, amount: [COIN, { denom: "uakt" }] }],
    ["MsgDelegate", { delegatorAddress: A, validatorAddress: B, amount: COIN }],
    ["MsgVote", { voter: A, proposalId: "354", option: "VOTE_OPTION_LATER" }],
    ["MsgVote", { voter: A, proposalId: "0", option: "VOTE_OPTION_YES" }],
    ["MsgVote", { voter: A, proposalId: "1.5", option: "VOTE_OPTION_YES" }],
    ["MsgCloseDeployment", { id: { owner: A } }],
    ["MsgAccountDeposit", { signer: B, id: { xid: "akash1a" }, deposit: { amount: COIN } }],
    ["MsgGrant", { granter: A, grantee: B, grant: {} }],
    ["MsgCreateVestingAccount", { fromAddress: A, toAddress: B, amount: [COIN], endTime: "soon" }]
  ])("has no sentence for %s when it does not know it or a part is missing", (name, data) => {
    expect(describeMessage({ type: `/module.v1.${name}`, data })).toBeUndefined();
  });
});

describe(listExecutedMessages.name, () => {
  it("lists what an authorized execution runs", () => {
    const data = { msgs: [{ typeUrl: "/x.MsgVote", decoded: { voter: A } }, { typeUrl: "/x.MsgNew", decoded: null }, "broken"] };

    expect(listExecutedMessages({ type: "/cosmos.authz.v1beta1.MsgExec", data })).toEqual([
      { type: "/x.MsgVote", data: { voter: A } },
      { type: "/x.MsgNew", data: null }
    ]);
    expect(listExecutedMessages({ type: "/x.MsgOther", data })).toEqual([]);
    expect(listExecutedMessages({ type: "/cosmos.authz.v1beta1.MsgExec", data: null })).toEqual([]);
    expect(listExecutedMessages({ type: "/cosmos.authz.v1beta1.MsgExec", data: {} })).toEqual([]);
  });
});

describe(findFailedMessage.name, () => {
  it("reads the position the chain names, if it does", () => {
    expect(findFailedMessage("failed to execute message; message index: 12: bid not open")).toBe(12);
    expect(findFailedMessage("out of gas")).toBeUndefined();
    expect(findFailedMessage(null)).toBeUndefined();
  });
});

describe(describeFailure.name, () => {
  it("keeps the reason and leaves out the chain's fixed words", () => {
    expect(describeFailure("failed to execute message; message index: 12: bid not open")).toBe("bid not open");
    expect(describeFailure("out of gas: failed to execute message; message index: 1: x")).toBe("out of gas: failed to execute message; message index: 1: x");
    expect(describeFailure("")).toBeUndefined();
    expect(describeFailure(null)).toBeUndefined();
  });
});

function event(type: string, key: string, value: string) {
  return {
    index: 0,
    type,
    msgIndex: 0,
    attributes: [
      ["other", "1uakt"],
      [key, value]
    ]
  };
}

function base64(content: object) {
  return Buffer.from(JSON.stringify(content)).toString("base64");
}

function write(parts: SummaryPart[] | undefined) {
  return parts?.map(writePart).join("");
}

function writePart(part: SummaryPart) {
  if (typeof part === "string") return part;

  switch (part.kind) {
    case "account":
      return `@${part.address}`;
    case "validator":
      return `%${part.operatorAddress}`;
    case "deployment":
      return `#${part.owner}/${part.dseq}`;
    case "proposal":
      return `proposal#${part.id}`;
    case "coins":
      return part.coins.map(({ denom, amount }) => `${amount}${denom}`).join("+");
    case "chain":
      return `chain#${part.channel}`;
    case "arrivedToken":
      return `${part.amount} of token \`${part.path}\``;
    case "code":
      return `\`${part.text}\``;
  }
}
