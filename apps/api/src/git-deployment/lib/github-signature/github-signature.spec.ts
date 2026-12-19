import { describe, expect, it } from "bun:test";

import { isValidGithubSignature, signGithubPayload } from "./github-signature";

const SECRET = "It's a Secret to Everybody";
const PAYLOAD = "Hello, World!";
const GITHUB_DOCUMENTED_SIGNATURE = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

describe(signGithubPayload.name, () => {
  it("returns the prefixed hex HMAC-SHA256 GitHub documents for its example", () => {
    expect(signGithubPayload(SECRET, PAYLOAD)).toBe(GITHUB_DOCUMENTED_SIGNATURE);
  });
});

describe(isValidGithubSignature.name, () => {
  it("returns true for GitHub's signature of the payload", () => {
    expect(isValidGithubSignature(SECRET, PAYLOAD, GITHUB_DOCUMENTED_SIGNATURE)).toBe(true);
  });

  it("returns false for a signature made with another secret", () => {
    expect(isValidGithubSignature(SECRET, PAYLOAD, signGithubPayload("another secret", PAYLOAD))).toBe(false);
  });

  it("returns false for a signature of another payload", () => {
    expect(isValidGithubSignature(SECRET, PAYLOAD, signGithubPayload(SECRET, "Hello, World?"))).toBe(false);
  });

  it("returns false for a prefixed signature of another length", () => {
    expect(isValidGithubSignature(SECRET, PAYLOAD, GITHUB_DOCUMENTED_SIGNATURE.slice(0, -2))).toBe(false);
  });

  it("returns false for the right digest without its prefix", () => {
    expect(isValidGithubSignature(SECRET, PAYLOAD, GITHUB_DOCUMENTED_SIGNATURE.replace("sha256=", "sha512="))).toBe(false);
  });

  it("returns false for an empty signature", () => {
    expect(isValidGithubSignature(SECRET, PAYLOAD, "")).toBe(false);
  });

  it("returns false when the delivery carries no signature", () => {
    expect(isValidGithubSignature(SECRET, PAYLOAD, undefined)).toBe(false);
  });
});
