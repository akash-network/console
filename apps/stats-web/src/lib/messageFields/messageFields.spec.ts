import { describe, expect, it } from "vitest";

import { toEventFields, toMessageFields } from "./messageFields";

const COIN = { denom: "uakt", amount: "25" };

describe(toMessageFields.name, () => {
  it("labels plain values and recognises accounts, validators and amounts", () => {
    expect(
      toMessageFields({
        hostUri: "https://p",
        count: 2,
        isOpen: true,
        isPaid: false,
        owner: "akash1a",
        validatorAddress: "akashvaloper1v",
        price: COIN,
        funds: [COIN, COIN]
      })
    ).toEqual([
      { label: "Host uri", value: "https://p" },
      { label: "Count", value: "2" },
      { label: "Is open", value: "Yes" },
      { label: "Is paid", value: "No" },
      { label: "Owner", value: { kind: "account", address: "akash1a" } },
      { label: "Validator address", value: { kind: "validator", operatorAddress: "akashvaloper1v" } },
      { label: "Price", value: { kind: "coins", coins: [COIN] } },
      { label: "Funds", value: { kind: "coins", coins: [COIN, COIN] } }
    ]);
  });

  it("keeps text that only starts or ends like an address as text", () => {
    expect(toMessageFields({ xid: "akash1a/42", note: "to akash1a", other: "akashvaloper1v/1", last: "from akashvaloper1v" })).toEqual([
      { label: "Xid", value: "akash1a/42" },
      { label: "Note", value: "to akash1a" },
      { label: "Other", value: "akashvaloper1v/1" },
      { label: "Last", value: "from akashvaloper1v" }
    ]);
  });

  it("leaves out what is empty", () => {
    expect(toMessageFields({ memo: "", info: {}, list: [], nothing: null, nested: { memo: "" }, attributes: [{ key: "region", value: "" }] })).toEqual([]);
    expect(toMessageFields(null)).toEqual([]);
  });

  it("numbers the entries of a list, unless there is only one", () => {
    expect(toMessageFields({ groups: [{ name: "a" }, { name: "b" }], scopes: ["x", "y"], sources: ["grant"], single: [{ name: "c" }] })).toEqual([
      { label: "Groups 1", fields: [{ label: "Name", value: "a" }] },
      { label: "Groups 2", fields: [{ label: "Name", value: "b" }] },
      { label: "Scopes 1", value: "x" },
      { label: "Scopes 2", value: "y" },
      { label: "Sources", value: "grant" },
      { label: "Single", fields: [{ label: "Name", value: "c" }] }
    ]);
  });

  it("lists attributes by their own names", () => {
    expect(
      toMessageFields({
        attributes: [
          { key: "ip-lease", value: "true" },
          { key: "region", value: "us" }
        ]
      })
    ).toEqual([
      {
        label: "Attributes",
        fields: [
          { label: "ip-lease", value: "true" },
          { label: "region", value: "us" }
        ]
      }
    ]);
    expect(toMessageFields({ pairs: [{ key: "region", value: 1 }] })).toEqual([
      {
        label: "Pairs",
        fields: [
          { label: "Key", value: "region" },
          { label: "Value", value: "1" }
        ]
      }
    ]);
  });

  it("shows resources in CPUs, GPUs and bytes, also from before their digits were plain text", () => {
    const amount = (text: string) => ({ val: Buffer.from(text).toString("base64") });
    const expected = [
      { label: "Cpu", value: "0.5" },
      { label: "Gpu", value: "2" },
      { label: "Memory", value: "537 MB" },
      {
        label: "Storage",
        fields: [
          { label: "Name", value: "default" },
          { label: "Quantity", value: "1.07 GB" }
        ]
      }
    ];

    expect(
      toMessageFields({
        cpu: { units: { val: "500" } },
        gpu: { units: { val: "2" } },
        memory: { quantity: { val: "536870912" } },
        storage: [{ name: "default", quantity: { val: "1073741824" } }]
      })
    ).toEqual(expected);
    expect(
      toMessageFields({
        cpu: { units: amount("500") },
        gpu: { units: amount("2") },
        memory: { quantity: amount("536870912") },
        storage: [{ name: "default", quantity: amount("1073741824") }]
      })
    ).toEqual(expected);
  });

  it("opens a wrapped message and JSON kept in base64", () => {
    const msg = Buffer.from('{"feed":"akt"}').toString("base64");

    expect(
      toMessageFields({
        msgs: [{ typeUrl: "/cosmos.gov.v1.MsgVote", value: "CgA=", decoded: { voter: "akash1a" } }],
        pubkey: { typeUrl: "/x.PubKey", value: "CgA=" },
        msg
      })
    ).toEqual([
      {
        label: "Msgs",
        fields: [
          { label: "Type", value: "Vote" },
          { label: "Voter", value: { kind: "account", address: "akash1a" } }
        ]
      },
      { label: "Pubkey", fields: [{ label: "Type", value: "Pub key" }] },
      { label: "Msg", fields: [{ label: "feed", value: "akt" }] }
    ]);
  });

  it("shows JSON kept in base64 as it is, without reading amounts into it", () => {
    const inner = base64({ result: "AQ==" });

    expect(
      toMessageFields({
        msg: base64({ price: COIN, cpu: { units: { val: "x" } }, tags: ["a", "b"], isFast: true, empty: {}, none: null, to: "akash1a", ibc_ack: inner })
      })
    ).toEqual([
      {
        label: "Msg",
        fields: [
          {
            label: "price",
            fields: [
              { label: "denom", value: "uakt" },
              { label: "amount", value: "25" }
            ]
          },
          { label: "cpu", fields: [{ label: "units", fields: [{ label: "val", value: "x" }] }] },
          {
            label: "tags",
            fields: [
              { label: "0", value: "a" },
              { label: "1", value: "b" }
            ]
          },
          { label: "isFast", value: "Yes" },
          { label: "to", value: { kind: "account", address: "akash1a" } },
          { label: "ibc_ack", fields: [{ label: "result", value: "AQ==" }] }
        ]
      }
    ]);
  });

  it("stops at a limit in JSON that is very deep or very long", () => {
    const long = base64({ list: Array.from({ length: 10_000 }, () => "x") });
    let field = toMessageFields({ msg: base64(nest(1_000)) })[0];
    let depth = 0;
    while ("fields" in field) {
      field = field.fields[0];
      depth++;
    }

    expect(depth).toBe(6);
    expect(field).toEqual({ label: "a", value: "…" });
    expect(toMessageFields({ msg: long })).toEqual([{ label: "Msg", value: `${long.slice(0, 300)}…` }]);
  });

  it("survives a resource amount that is not a number", () => {
    expect(toMessageFields({ cpu: { units: { val: "*" } }, memory: { quantity: { val: Buffer.from("lots").toString("base64") } } })).toEqual([
      { label: "Cpu", fields: [{ label: "Units", fields: [{ label: "Val", value: "*" }] }] },
      { label: "Memory", fields: [{ label: "Quantity", fields: [{ label: "Val", value: "bG90cw==" }] }] }
    ]);
  });

  it("cuts very long text", () => {
    expect(toMessageFields({ cert: "x".repeat(301), key: "x".repeat(300) })).toEqual([
      { label: "Cert", value: `${"x".repeat(300)}…` },
      { label: "Key", value: "x".repeat(300) }
    ]);
  });
});

describe(toEventFields.name, () => {
  it("keeps the chain's own names and shows its amounts, without the message position", () => {
    expect(
      toEventFields({
        attributes: [
          ["recipient", "akash1a"],
          ["amount", "25uakt,3ibc/AB12"],
          ["fee", ""],
          ["hash", "25abc"],
          ["mixed", "25uakt,3abc"],
          ["msg_index", "0"]
        ]
      })
    ).toEqual([
      { label: "recipient", value: { kind: "account", address: "akash1a" } },
      {
        label: "amount",
        value: {
          kind: "coins",
          coins: [
            { denom: "uakt", amount: "25" },
            { denom: "ibc/AB12", amount: "3" }
          ]
        }
      },
      { label: "hash", value: "25abc" },
      { label: "mixed", value: "25uakt,3abc" }
    ]);
  });
});

function base64(content: object) {
  return Buffer.from(JSON.stringify(content)).toString("base64");
}

function nest(levels: number): object {
  let value: object = { a: 1 };
  for (let level = 1; level < levels; level++) value = { a: value };
  return value;
}
