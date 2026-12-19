import { describe, expect, it } from "bun:test";

import { CreateAppRequestSchema, MAX_APP_ENV_NAME_LENGTH } from "./app.schema";

describe("CreateAppRequestSchema", () => {
  describe("env", () => {
    it("accepts variables with plain names and values", () => {
      const result = parseEnv({ NEXT_PUBLIC_API_URL: "https://api.example.com", MULTILINE: "line one\nline two", EMPTY: "" });

      expect(result).toEqual({
        success: true,
        data: expect.objectContaining({
          data: expect.objectContaining({ env: { NEXT_PUBLIC_API_URL: "https://api.example.com", MULTILINE: "line one\nline two", EMPTY: "" } })
        })
      });
    });

    it("accepts a name as long as one file name", () => {
      const name = "A".repeat(MAX_APP_ENV_NAME_LENGTH);

      expect(parseEnv({ [name]: "value" }).success).toBe(true);
    });

    it("refuses a name longer than one file name", () => {
      const result = parseEnv({ ["A".repeat(MAX_APP_ENV_NAME_LENGTH + 1)]: "value" });

      expect(result.success).toBe(false);
      expect(result.error?.issues.map(issue => issue.message)).toContain(`Variable names hold at most ${MAX_APP_ENV_NAME_LENGTH} characters`);
    });

    it("refuses a value that holds a NUL character", () => {
      const result = parseEnv({ TOKEN: "before\0after" });

      expect(result.success).toBe(false);
      expect(result.error?.issues.map(issue => issue.message)).toEqual(["Variable values cannot hold a NUL character"]);
    });
  });

  function parseEnv(env: Record<string, string>) {
    return CreateAppRequestSchema.safeParse({ data: { name: "web", repository: "acme/web-shop", env } });
  }
});
