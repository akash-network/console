import { describe, expect, it } from "vitest";

import { restoreLineBreaks } from "./restoreLineBreaks";

describe(restoreLineBreaks.name, () => {
  it("breaks a text whose line breaks were typed out", () => {
    expect(restoreLineBreaks("# Title\\n\\nBody")).toBe("# Title\n\nBody");
  });

  it("leaves a text with real line breaks alone", () => {
    expect(restoreLineBreaks("Use \\n to\nbreak")).toBe("Use \\n to\nbreak");
  });
});
