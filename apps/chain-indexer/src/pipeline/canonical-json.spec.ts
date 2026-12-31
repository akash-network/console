import { describe, expect, it } from "vitest";

import { toCanonicalJson } from "@src/pipeline/canonical-json";

describe(toCanonicalJson.name, () => {
  it("serializes plain objects unchanged", () => {
    expect(toCanonicalJson({ denom: "uakt", amount: "100" }, 1_000)).toEqual({ denom: "uakt", amount: "100" });
  });

  it("converts bigint values to strings", () => {
    expect(toCanonicalJson({ gasLimit: 200_000n }, 1_000)).toEqual({ gasLimit: "200000" });
  });

  it("converts byte arrays to base64 strings", () => {
    expect(toCanonicalJson({ payload: Uint8Array.from([1, 2, 3]) }, 1_000)).toEqual({ payload: Buffer.from([1, 2, 3]).toString("base64") });
  });

  it("converts Buffers to base64 strings instead of Buffer#toJSON output", () => {
    expect(toCanonicalJson({ payload: Buffer.from([1, 2, 3]) }, 1_000)).toEqual({ payload: Buffer.from([1, 2, 3]).toString("base64") });
  });

  it("returns null when the serialized value exceeds maxBytes", () => {
    expect(toCanonicalJson({ memo: "x".repeat(100) }, 50)).toBeNull();
  });

  it("drops NUL characters from string values and map keys, which Postgres jsonb rejects", () => {
    expect(toCanonicalJson({ title: "free\u0000money", attributes: { "k\u0000": "v" } }, 1_000)).toEqual({ title: "freemoney", attributes: { k: "v" } });
  });

  it("keeps a literal backslash-u0000 sequence, which is not a NUL character", () => {
    expect(toCanonicalJson({ memo: "\\u0000" }, 1_000)).toEqual({ memo: "\\u0000" });
  });

  it("returns null for undefined values", () => {
    expect(toCanonicalJson(undefined, 1_000)).toBeNull();
  });
});
