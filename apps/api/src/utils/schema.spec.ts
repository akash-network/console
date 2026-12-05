import { describe, expect, it } from "bun:test";

import { DseqSchema, MAX_DSEQ } from "./schema";

describe("DseqSchema", () => {
  it("accepts the largest dseq the chain stores", () => {
    expect(DseqSchema.parse("18446744073709551615")).toBe("18446744073709551615");
  });

  it("refuses a dseq one past the largest the chain stores", () => {
    const result = DseqSchema.safeParse("18446744073709551616");

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({ code: "too_big", maximum: MAX_DSEQ });
  });

  it("refuses a dseq far past the largest the chain stores", () => {
    expect(DseqSchema.safeParse("999999999999999999999").success).toBe(false);
  });

  it("accepts the smallest positive dseq", () => {
    expect(DseqSchema.parse("1")).toBe("1");
  });

  it("refuses zero", () => {
    expect(DseqSchema.safeParse("0").success).toBe(false);
  });
});
