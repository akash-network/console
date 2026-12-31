import { faker } from "@faker-js/faker";
import { describe, expect, it } from "vitest";

import { TEAM_TOP_UP_IDEMPOTENCY_KEY_PREFIX, TOP_UP_IDEMPOTENCY_KEY_PREFIX, topUpAttemptKeyOf } from "./top-up-attempt-key";

describe(topUpAttemptKeyOf.name, () => {
  it("reads the client's key from a personal top-up", () => {
    const attemptKey = faker.string.uuid();

    expect(topUpAttemptKeyOf(`${TOP_UP_IDEMPOTENCY_KEY_PREFIX}${faker.string.uuid()}_${attemptKey}`)).toBe(attemptKey);
  });

  it("reads the client's key from a team top-up", () => {
    const attemptKey = faker.string.uuid();

    expect(topUpAttemptKeyOf(`${TEAM_TOP_UP_IDEMPOTENCY_KEY_PREFIX}${faker.string.uuid()}_${faker.string.uuid()}_${attemptKey}`)).toBe(attemptKey);
  });

  it.each([null, "", `wallet_reload_${faker.string.uuid()}`])("reads no key from a charge the client did not start: %s", idempotencyKey => {
    expect(topUpAttemptKeyOf(idempotencyKey)).toBeNull();
  });
});
