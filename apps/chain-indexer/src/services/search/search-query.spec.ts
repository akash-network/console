import { toBech32 } from "@cosmjs/encoding";
import { describe, expect, it } from "vitest";

import { classifySearchQuery } from "@src/services/search/search-query";

const KEY_BYTES = Uint8Array.from({ length: 20 }, (_, index) => index + 1);
const KEY_HEX = "0102030405060708090A0B0C0D0E0F1011121314";

describe(classifySearchQuery.name, () => {
  it("reads digits as a height", () => {
    expect(classifySearchQuery("12345")).toEqual({ kind: "height", height: 12345 });
    expect(classifySearchQuery("0")).toEqual({ kind: "height", height: 0 });
    expect(classifySearchQuery("999999999999999")).toEqual({ kind: "height", height: 999999999999999 });
  });

  it("reads more digits than a height can have as a moniker prefix", () => {
    expect(classifySearchQuery("1234567890123456")).toEqual({ kind: "monikerPrefix", prefix: "1234567890123456" });
  });

  it("reads 64 hex characters as an uppercase transaction hash", () => {
    expect(classifySearchQuery("ab".repeat(32))).toEqual({ kind: "transactionHash", hash: "AB".repeat(32) });
  });

  it("reads 40 hex characters as an uppercase consensus address", () => {
    expect(classifySearchQuery(KEY_HEX.toLowerCase())).toEqual({ kind: "consensusAddress", hexAddress: KEY_HEX });
  });

  it("reads hex of any other length as a moniker prefix", () => {
    expect(classifySearchQuery("ab".repeat(31))).toEqual({ kind: "monikerPrefix", prefix: "ab".repeat(31) });
    expect(classifySearchQuery("ab".repeat(33))).toEqual({ kind: "monikerPrefix", prefix: "ab".repeat(33) });
    expect(classifySearchQuery(`${KEY_HEX}0`)).toEqual({ kind: "monikerPrefix", prefix: `${KEY_HEX}0` });
  });

  it("reads bech32 addresses by their prefix, in either letter case", () => {
    const account = toBech32("akash", KEY_BYTES);
    const operator = toBech32("akashvaloper", KEY_BYTES);

    expect(classifySearchQuery(account)).toEqual({ kind: "accountAddress", address: account });
    expect(classifySearchQuery(account.toUpperCase())).toEqual({ kind: "accountAddress", address: account });
    expect(classifySearchQuery(operator)).toEqual({ kind: "operatorAddress", address: operator });
  });

  it("reads a bech32 consensus address as the hex address it encodes", () => {
    expect(classifySearchQuery(toBech32("akashvalcons", KEY_BYTES))).toEqual({ kind: "consensusAddress", hexAddress: KEY_HEX });
  });

  it("reads a bech32 address of another chain or with a broken checksum as a moniker prefix", () => {
    const foreign = toBech32("cosmos", KEY_BYTES);
    const account = toBech32("akash", KEY_BYTES);
    const broken = `${account.slice(0, -1)}${account.endsWith("q") ? "p" : "q"}`;

    expect(classifySearchQuery(foreign)).toEqual({ kind: "monikerPrefix", prefix: foreign });
    expect(classifySearchQuery(broken)).toEqual({ kind: "monikerPrefix", prefix: broken });
  });

  it("keeps a moniker prefix as typed", () => {
    expect(classifySearchQuery("Akash Validator")).toEqual({ kind: "monikerPrefix", prefix: "Akash Validator" });
  });
});
