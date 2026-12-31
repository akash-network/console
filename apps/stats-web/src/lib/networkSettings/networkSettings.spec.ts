import { describe, expect, it } from "vitest";

import type { NetworkSetting } from "./networkSettings";
import { toSettingGroups } from "./networkSettings";

const ACCOUNT = "akash1aagclq778tq4ga0lke3wrd3mgw0rt3cc6670dp";

describe(toSettingGroups.name, () => {
  it.each([
    ["a whole number of days", { staking: { unbonding_time: "1814400s" } }, "Time to unstake", ["21 days"]],
    ["a single day", { gov: { expedited_voting_period: "86400s" } }, "Time to vote when expedited", ["1 day"]],
    ["hours when days leave a rest", { gov: { voting_period: "90000s" } }, "Time to vote", ["25 hours"]],
    ["minutes", { slashing: { downtime_jail_duration: "600s" } }, "Time in jail for missing more", ["10 minutes"]],
    ["seconds when minutes leave a rest", { oracle: { max_price_staleness_period: "90s" } }, "Oldest usable price", ["90 seconds"]],
    ["parts of a second", { oracle: { twap_window: "1.500s" } }, "Time the price is averaged over", ["1.5 seconds"]],
    ["a share", { gov: { quorum: "0.334000000000000000" } }, "Share of the stake that has to vote", ["33.4%"]],
    ["a small share", { slashing: { slash_fraction_downtime: "0.000100000000000000" } }, "Stake lost for missing more", ["0.01%"]],
    ["a count", { mint: { blocks_per_year: "5256000" } }, "Blocks expected in a year", ["5,256,000"]],
    ["basis points", { bme: { mint_spread_bps: 25 } }, "Spread when ACT is made", ["0.25%"]],
    ["basis points in text", { oracle: { max_price_deviation_bps: "150" } }, "Most that sources may differ", ["1.5%"]],
    ["a percentage", { bme: { epoch_blocks_backoff_percent: 10 } }, "Longer wait for each step below the warning", ["10%"]],
    ["bytes", { consensus: { block: { max_bytes: "22020096" } } }, "Largest block", ["22.0 MB"]],
    ["a limit that is off", { consensus: { block: { max_gas: "-1" } } }, "Most gas in a block", ["No limit"]],
    ["a limit that is on", { consensus: { block: { max_gas: "4000000" } } }, "Most gas in a block", ["4,000,000"]],
    ["a token", { staking: { bond_denom: "uakt" } }, "Token to stake", ["AKT"]],
    ["yes", { sink: { enabled: true } }, "Open to move AKT to Solana", ["Yes"]],
    ["no", { sink: { enabled: false } }, "Open to move AKT to Solana", ["No"]],
    ["other text", { oracle: { prune_epoch: "hour" } }, "Old prices are removed every", ["hour"]],
    ["a list of texts", { consensus: { validator: { pub_key_types: ["ed25519", "secp256k1"] } } }, "Kinds of validator keys", ["ed25519", "secp256k1"]],
    ["messages", { hold: { allowed_msgs: ["/akash.market.v1beta5.MsgCloseLease"] } }, "What a frozen wallet can still do", ["Close lease"]],
    ["an account", { sink: { pause_guardian: ACCOUNT } }, "Account that can pause it", [{ kind: "account", address: ACCOUNT }]],
    [
      "one amount",
      { sink: { max_epoch_refund: { denom: "uakt", amount: "5" } } },
      "Most refunded in a period",
      [{ kind: "coins", coins: [{ denom: "uakt", amount: "5" }] }]
    ],
    [
      "amounts",
      {
        deployment: {
          min_deposits: [
            { denom: "uact", amount: "5" },
            { denom: "uakt", amount: "6" }
          ]
        }
      },
      "Deposit for a deployment",
      [
        {
          kind: "coins",
          coins: [
            { denom: "uact", amount: "5" },
            { denom: "uakt", amount: "6" }
          ]
        }
      ]
    ]
  ])("shows %s", (_, params, label, expected) => {
    expect(settingsOf(params).find(setting => setting.label === label)?.value).toEqual(expected);
  });

  it("says what a setting means that the chain leaves out because it is off, and skips the others", () => {
    expect(settingsOf({ gov: { burn_vote_veto: true, proposal_cancel_dest: "" }, hold: { allowed_msgs: [] } })).toEqual([
      { label: "Deposit burned when too few vote", field: "gov.burn_vote_quorum", value: ["No"] },
      { label: "Deposit burned after a veto", field: "gov.burn_vote_veto", value: ["Yes"] },
      { label: "Deposit burned when the vote never starts", field: "gov.burn_proposal_deposit_prevote", value: ["No"] },
      { label: "Where that share goes", field: "gov.proposal_cancel_dest", value: ["Burned"] },
      { label: "What a frozen wallet can still do", field: "hold.allowed_msgs", value: ["Nothing"] }
    ]);
  });

  it("adds a setting nobody described after the others of its module", () => {
    const [group] = toSettingGroups({ market: { new_time_limit: "600s", order_max_bids: 20 } });

    expect(group.title).toBe("Marketplace");
    expect(group.settings).toEqual([
      { label: "Most bids on an order", field: "market.order_max_bids", value: ["20"] },
      { label: "New time limit", field: "market.new_time_limit", value: ["10 minutes"] }
    ]);
  });

  it("puts a module nobody described at the end, and keeps a value it can't read as it is", () => {
    const params = { escrow: { rates: [{ first: 1, second: [null] }] }, staking: { max_validators: 100 } };

    expect(toSettingGroups(params)).toEqual([
      { title: "Staking", settings: [{ label: "Most active validators", field: "staking.max_validators", value: ["100"] }] },
      { title: "Other", settings: [{ label: "Rates", field: "escrow.rates", value: ['{"first":1,"second":[null]}'] }] }
    ]);
  });

  it("shows nothing for a module the chain says nothing about", () => {
    expect(toSettingGroups({})).toEqual([]);
  });

  function settingsOf(params: object): NetworkSetting[] {
    return toSettingGroups(params).flatMap(({ settings }) => settings);
  }
});
