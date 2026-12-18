import { describe, expect, it } from "vitest";

import { stripNulCharacters, stripNulCharactersDeep } from "@src/lib/strip-nul-characters";

describe(stripNulCharacters.name, () => {
  it("removes every NUL character", () => {
    expect(stripNulCharacters("\u0000a\u0000b\u0000")).toBe("ab");
  });

  it("returns a string without NUL characters unchanged", () => {
    expect(stripNulCharacters("akash1abc \\u0000 literal")).toBe("akash1abc \\u0000 literal");
  });
});

describe(stripNulCharactersDeep.name, () => {
  it("cleans nested strings and object keys while keeping other values", () => {
    const value = { "k\u0000ey": ["a\u0000", { inner: "b\u0000c", count: 3, flag: true, none: null }] };

    expect(stripNulCharactersDeep(value)).toEqual({ key: ["a", { inner: "bc", count: 3, flag: true, none: null }] });
  });
});
