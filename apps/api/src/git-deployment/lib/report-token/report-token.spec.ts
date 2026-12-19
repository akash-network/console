import { describe, expect, it } from "bun:test";

import { hashReportToken, matchesReportToken, mintReportToken } from "./report-token";

describe(mintReportToken.name, () => {
  it("returns a URL-safe token of 32 random bytes", () => {
    const { token } = mintReportToken();

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
  });

  it("returns the hash of the token it mints", () => {
    const { token, hash } = mintReportToken();

    expect(hash).toBe(hashReportToken(token));
  });

  it("returns a different token every time", () => {
    expect(mintReportToken().token).not.toBe(mintReportToken().token);
  });
});

describe(hashReportToken.name, () => {
  it("returns the hex SHA-256 digest of the token", () => {
    expect(hashReportToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe(matchesReportToken.name, () => {
  it("returns true for the token the hash was made from", () => {
    const { token, hash } = mintReportToken();

    expect(matchesReportToken(token, hash)).toBe(true);
  });

  it("returns false for another token of the same length", () => {
    const { hash } = mintReportToken();

    expect(matchesReportToken(mintReportToken().token, hash)).toBe(false);
  });

  it("returns false for a hash of another length", () => {
    const { token, hash } = mintReportToken();

    expect(matchesReportToken(token, hash.slice(0, 62))).toBe(false);
  });

  it("returns false when the build has no hash", () => {
    expect(matchesReportToken(mintReportToken().token, null)).toBe(false);
  });

  it("returns false for an empty hash", () => {
    expect(matchesReportToken(mintReportToken().token, "")).toBe(false);
  });
});
