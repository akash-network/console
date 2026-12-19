import { describe, expect, it } from "bun:test";

import { readInstallationChoice, readInstallState, signInstallationChoice, signInstallState } from "./install-state";

const SECRET = "install-secret";
const NOW = 1_699_999_000_000;
const STATE = { userId: "user-1", organizationId: "org-1", expiresAt: 1_700_000_000_000 };
const SIGNED_STATE =
  "eyJ1c2VySWQiOiJ1c2VyLTEiLCJvcmdhbml6YXRpb25JZCI6Im9yZy0xIiwiZXhwaXJlc0F0IjoxNzAwMDAwMDAwMDAwfQ.BBNBh3e23-0yWh3E0nl0iKzN41M5WTOh9vfzjwKkSWE";
const SIGNATURE_OF_EMPTY_PAYLOAD = "wyF51QrFlFEXvAOnVTSB5RJNAarI8ex_JF7NfUEKouM";
const CHOICE = {
  userId: "user-1",
  organizationId: "org-1",
  installation: { installationId: "222", accountLogin: "akash-network", accountType: "Organization" },
  expiresAt: 1_700_000_000_000
};
const SIGNED_CHOICE =
  "eyJ1c2VySWQiOiJ1c2VyLTEiLCJvcmdhbml6YXRpb25JZCI6Im9yZy0xIiwiaW5zdGFsbGF0aW9uIjp7Imluc3RhbGxhdGlvbklkIjoiMjIyIiwiYWNjb3VudExvZ2luIjoiYWthc2gtbmV0d29yayIsImFjY291bnRUeXBlIjoiT3JnYW5pemF0aW9uIn0sImV4cGlyZXNBdCI6MTcwMDAwMDAwMDAwMH0.QPR_YpCWjI5Xh39TzcOvVV91K0_AqPY2_q9qRan8ytE";

describe(signInstallState.name, () => {
  it("returns the base64url state and its HMAC under the install purpose, joined by a dot", () => {
    expect(signInstallState(SECRET, STATE)).toBe(SIGNED_STATE);
  });
});

describe(readInstallState.name, () => {
  it("returns the state it was signed with", () => {
    expect(readInstallState(SECRET, SIGNED_STATE, NOW)).toEqual(STATE);
  });

  it("returns a state that expires one millisecond from now", () => {
    expect(readInstallState(SECRET, SIGNED_STATE, STATE.expiresAt - 1)).toEqual(STATE);
  });

  it("returns undefined for a state that expires right now", () => {
    expect(readInstallState(SECRET, SIGNED_STATE, STATE.expiresAt)).toBeUndefined();
  });

  it("returns undefined for an expired state", () => {
    expect(readInstallState(SECRET, SIGNED_STATE, STATE.expiresAt + 1)).toBeUndefined();
  });

  it("returns undefined for a state signed with another secret", () => {
    expect(readInstallState(SECRET, signInstallState("another secret", STATE), NOW)).toBeUndefined();
  });

  it("returns undefined for a payload carrying the signature of another payload", () => {
    const [, signatureOfAnotherUser] = signInstallState(SECRET, { ...STATE, userId: "user-2" }).split(".");
    const [payload] = SIGNED_STATE.split(".");

    expect(readInstallState(SECRET, `${payload}.${signatureOfAnotherUser}`, NOW)).toBeUndefined();
  });

  it("returns undefined for a signature of another length", () => {
    expect(readInstallState(SECRET, SIGNED_STATE.slice(0, -4), NOW)).toBeUndefined();
  });

  it("returns undefined for a value with a third part", () => {
    expect(readInstallState(SECRET, `${SIGNED_STATE}.extra`, NOW)).toBeUndefined();
  });

  it("returns undefined for a value with no signature part", () => {
    expect(readInstallState(SECRET, SIGNED_STATE.split(".")[0], NOW)).toBeUndefined();
  });

  it("returns undefined for a value with an empty signature", () => {
    expect(readInstallState(SECRET, `${SIGNED_STATE.split(".")[0]}.`, NOW)).toBeUndefined();
  });

  it("returns undefined for an empty payload, even correctly signed", () => {
    expect(readInstallState(SECRET, `.${SIGNATURE_OF_EMPTY_PAYLOAD}`, NOW)).toBeUndefined();
  });

  it("returns undefined for an installation choice, which is signed for another purpose", () => {
    expect(readInstallState(SECRET, SIGNED_CHOICE, NOW)).toBeUndefined();
  });
});

describe(signInstallationChoice.name, () => {
  it("returns the base64url choice and its HMAC under the choice purpose, joined by a dot", () => {
    expect(signInstallationChoice(SECRET, CHOICE)).toBe(SIGNED_CHOICE);
  });
});

describe(readInstallationChoice.name, () => {
  it("returns the choice it was signed with", () => {
    expect(readInstallationChoice(SECRET, SIGNED_CHOICE, NOW)).toEqual(CHOICE);
  });

  it("returns undefined for a choice that expires right now", () => {
    expect(readInstallationChoice(SECRET, SIGNED_CHOICE, CHOICE.expiresAt)).toBeUndefined();
  });

  it("returns undefined for a choice signed with another secret", () => {
    expect(readInstallationChoice(SECRET, signInstallationChoice("another secret", CHOICE), NOW)).toBeUndefined();
  });

  it("returns undefined for an install state, which is signed for another purpose", () => {
    expect(readInstallationChoice(SECRET, SIGNED_STATE, NOW)).toBeUndefined();
  });
});
