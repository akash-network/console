import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";

import { buildRegistryUsernameOf, hashRegistrySecret, matchesRegistrySecret, mintRegistrySecret, pullRegistryUsernameOf } from "./registry-secret";

describe("registry secret", () => {
  describe(mintRegistrySecret.name, () => {
    it("returns a random secret and its SHA-256", () => {
      const first = mintRegistrySecret();
      const second = mintRegistrySecret();

      expect(first.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(first.hash).toBe(createHash("sha256").update(first.secret).digest("hex"));
      expect(second.secret).not.toBe(first.secret);
    });
  });

  describe(buildRegistryUsernameOf.name, () => {
    it("prefixes the build id with build_", () => {
      expect(buildRegistryUsernameOf("4f1c")).toBe("build_4f1c");
    });
  });

  describe(pullRegistryUsernameOf.name, () => {
    it("prefixes the credential id with pull_", () => {
      expect(pullRegistryUsernameOf("4f1c")).toBe("pull_4f1c");
    });
  });

  describe(hashRegistrySecret.name, () => {
    it("returns the hex SHA-256 of the secret", () => {
      expect(hashRegistrySecret("hunter2")).toBe("f52fbd32b2b3b86ff88ef6c490628285f482af15ddcb29541f94bcf526a3f6c7");
    });
  });

  describe(matchesRegistrySecret.name, () => {
    it("accepts the secret the hash was made from", () => {
      const { secret, hash } = mintRegistrySecret();

      expect(matchesRegistrySecret(secret, hash)).toBe(true);
    });

    it("refuses another secret", () => {
      const { hash } = mintRegistrySecret();

      expect(matchesRegistrySecret(mintRegistrySecret().secret, hash)).toBe(false);
    });

    it("refuses any secret when no hash is stored", () => {
      expect(matchesRegistrySecret("", null)).toBe(false);
    });

    it("refuses a secret compared with a stored hash of another length", () => {
      expect(matchesRegistrySecret("hunter2", "f52fbd32")).toBe(false);
    });
  });
});
