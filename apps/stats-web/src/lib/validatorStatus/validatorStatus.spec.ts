import { describe, expect, it } from "vitest";

import { validatorStatusText } from "./validatorStatus";

const SINCE = "2026-12-03T10:00:00.000Z";

describe(validatorStatusText.name, () => {
  it("tells since when a validator is out of the active set, and whether it was jailed", () => {
    expect(validatorStatusText({ status: "unbonding", jailed: true, inactiveSince: SINCE })).toBe("Jailed since Dec 3, 2026");
    expect(validatorStatusText({ status: "unbonded", jailed: false, inactiveSince: SINCE })).toBe("Inactive since Dec 3, 2026");
  });

  it("leaves the date out when it is not known", () => {
    expect(validatorStatusText({ status: "unbonded", jailed: true, inactiveSince: null })).toBe("Jailed");
    expect(validatorStatusText({ status: null, jailed: false, inactiveSince: null })).toBe("Inactive");
  });

  it("calls a bonded validator active", () => {
    expect(validatorStatusText({ status: "bonded", jailed: false, inactiveSince: null })).toBe("Active");
  });
});
