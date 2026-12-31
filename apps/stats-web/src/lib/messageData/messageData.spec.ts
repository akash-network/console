import { describe, expect, it } from "vitest";

import { isCoin, normalizeMessageData, parseBase64Json, readPath, readWrappedMessage } from "./messageData";

describe(normalizeMessageData.name, () => {
  it("spells every key in camelCase and drops the type marks of the oldest messages", () => {
    expect(normalizeMessageData({ $type: "akash.Msg", host_uri: "https://a", resources_offer: [{ signed_by: { any_of: ["x"] } }], oauth_2_id: null })).toEqual({
      hostUri: "https://a",
      resourcesOffer: [{ signedBy: { anyOf: ["x"] } }],
      oauth2Id: null
    });
  });

  it("puts a number that was split in two back together", () => {
    expect(normalizeMessageData({ dseq: { low: 5_295_909, high: 0, unsigned: true } })).toEqual({ dseq: "5295909" });
    expect(normalizeMessageData({ dseq: { low: -1, high: 1, unsigned: true } })).toEqual({ dseq: "8589934591" });
    expect(normalizeMessageData({ offset: { low: -2, high: -1, unsigned: false } })).toEqual({ offset: "-2" });
    expect(normalizeMessageData({ offset: { low: -2, high: -1, unsigned: true } })).toEqual({ offset: "18446744073709551614" });
  });

  it("leaves an object alone that only looks like a split number", () => {
    for (const value of [
      { low: 1, high: 2 },
      { low: "1", high: 2, unsigned: true },
      { low: 1, high: "2", unsigned: true },
      { low: 1, high: 2, unsigned: 1 },
      { low: 1.5, high: 2, unsigned: true },
      { low: 1, high: 2.5, unsigned: true }
    ]) {
      expect(normalizeMessageData(value)).toEqual(value);
    }
  });
});

describe(readPath.name, () => {
  it("follows a path and stops where a step is missing", () => {
    expect(readPath({ id: { owner: "akash1a" } }, "id.owner")).toBe("akash1a");
    expect(readPath({ id: null }, "id.owner")).toBeUndefined();
    expect(readPath({ id: ["akash1a"] }, "id.0")).toBeUndefined();
    expect(readPath(undefined, "id")).toBeUndefined();
  });
});

describe(isCoin.name, () => {
  it("accepts a denom with a whole or decimal amount and nothing else", () => {
    expect(isCoin({ denom: "uakt", amount: "25" })).toBe(true);
    expect(isCoin({ denom: "uact", amount: "36.47865" })).toBe(true);

    for (const value of [
      { denom: "uakt" },
      { denom: "uakt", amount: 25 },
      { denom: 1, amount: "25" },
      { denom: "uakt", amount: "a lot" },
      { denom: "uakt", amount: "25 or more" },
      { denom: "uakt", amount: "-25" },
      { denom: "uakt", amount: "25", memo: "" },
      null
    ]) {
      expect(isCoin(value)).toBe(false);
    }
  });
});

describe(readWrappedMessage.name, () => {
  it("reads the type of a wrapped message and what it says, if that is known", () => {
    expect(readWrappedMessage({ typeUrl: "/a.MsgB", value: "", decoded: { x: 1 } })).toEqual({ type: "/a.MsgB", data: { x: 1 } });
    expect(readWrappedMessage({ typeUrl: "/a.MsgB", value: "" })).toEqual({ type: "/a.MsgB", data: null });
    expect(readWrappedMessage({ value: "" })).toBeUndefined();
    expect(readWrappedMessage("/a.MsgB")).toBeUndefined();
  });
});

describe(parseBase64Json.name, () => {
  it("reads JSON out of base64, accents included", () => {
    expect(parseBase64Json(Buffer.from('{"memo":"café"}').toString("base64"))).toEqual({ memo: "café" });
  });

  it("is undefined for anything else", () => {
    expect(parseBase64Json("not base64!")).toBeUndefined();
    expect(parseBase64Json(Buffer.from("no json").toString("base64"))).toBeUndefined();
    expect(parseBase64Json({ memo: "" })).toBeUndefined();
  });
});
