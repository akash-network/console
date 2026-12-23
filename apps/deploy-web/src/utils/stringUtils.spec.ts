import { describe, expect, it } from "vitest";

import { pluralize } from "./stringUtils";

describe("stringUtils", () => {
  describe(pluralize.name, () => {
    it("names one in the singular and any other count in the plural", () => {
      expect(pluralize(1, "H100")).toBe("1 H100");
      expect(pluralize(6, "H100")).toBe("6 H100s");
      expect(pluralize(0, "H100")).toBe("0 H100s");
    });
  });
});
