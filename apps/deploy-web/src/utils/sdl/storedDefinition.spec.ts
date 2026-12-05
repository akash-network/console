import { describe, expect, it } from "bun:test";

import {
  hasSdlReference,
  isStoredSdlRedeployable,
  isStoredSdlSelfContained,
  leavesWithheldEnvValuesBlank,
  mayHaveEnvValuesBlankedAway
} from "./storedDefinition";

describe("storedDefinition", () => {
  describe(hasSdlReference.name, () => {
    it("is true for a secret reference in an env value", () => {
      expect(hasSdlReference(sdlWithEnv(["TOKEN=ac-secret://s0_e0"]))).toBe(true);
    });

    it("is true for a reference of a kind it does not recognize", () => {
      expect(hasSdlReference(sdlWithEnv(["TOKEN=ac-var://s0_e0"]))).toBe(true);
    });

    it("is true for a reference in a registry credential", () => {
      expect(hasSdlReference(sdlWithCredentials("ac-secret://s0_c_password"))).toBe(true);
    });

    it("is false for a value that merely contains the spelling", () => {
      expect(hasSdlReference(sdlWithEnv(["TOKEN=see ac-secret://s0_e0 for details"]))).toBe(false);
    });

    it("is false for a value the reference spelling only prefixes", () => {
      expect(hasSdlReference(sdlWithEnv(["TOKEN=ac-secret://s0_e0-suffixed"]))).toBe(false);
    });

    it("is false for an sdl carrying real values", () => {
      expect(hasSdlReference(sdlWithEnv(["TOKEN=a-real-token"]))).toBe(false);
    });

    it("is false for an sdl that does not parse", () => {
      expect(hasSdlReference("services: [unclosed")).toBe(false);
    });
  });

  describe(leavesWithheldEnvValuesBlank.name, () => {
    it("is true when a key the api blanked is still blank", () => {
      expect(leavesWithheldEnvValuesBlank(sdlWithEnv(["TOKEN="]), sdlWithEnv(["TOKEN="]))).toBe(true);
    });

    it("is true when only some of the keys the api blanked have been filled in", () => {
      expect(leavesWithheldEnvValuesBlank(sdlWithEnv(["TOKEN=given", "OTHER="]), sdlWithEnv(["TOKEN=", "OTHER="]))).toBe(true);
    });

    it("is true when a key the api blanked in another service is still blank", () => {
      expect(leavesWithheldEnvValuesBlank(sdlWithTwoServices(["TOKEN=given"], ["OTHER="]), sdlWithTwoServices(["TOKEN="], ["OTHER="]))).toBe(true);
    });

    it("is false once every key the api blanked has been given a value", () => {
      expect(leavesWithheldEnvValuesBlank(sdlWithEnv(["TOKEN=given", "OTHER=given"]), sdlWithEnv(["TOKEN=", "OTHER="]))).toBe(false);
    });

    it("is false when the withheld name was supplied and another service leaves its own same-named value blank", () => {
      expect(leavesWithheldEnvValuesBlank(sdlWithTwoServices(["TOKEN=given"], ["TOKEN="]), sdlWithTwoServices(["TOKEN="], ["TOKEN=given"]))).toBe(false);
    });

    it("is false for a blank key of the user's own that the api's record never held", () => {
      expect(leavesWithheldEnvValuesBlank(sdlWithEnv(["OPTIONAL="]), sdlWithEnv(["TOKEN=given"]))).toBe(false);
    });

    it("is false when the api's record blanked nothing", () => {
      expect(leavesWithheldEnvValuesBlank(sdlWithEnv(["TOKEN="]), sdlWithoutEnv())).toBe(false);
    });

    it("does not treat a bare name as blank, because it inherits from the host environment", () => {
      expect(leavesWithheldEnvValuesBlank(sdlWithEnv(["TOKEN"]), sdlWithEnv(["TOKEN"]))).toBe(false);
    });

    it("is false when the edited sdl does not parse", () => {
      expect(leavesWithheldEnvValuesBlank("services: [unclosed", sdlWithEnv(["TOKEN="]))).toBe(false);
    });

    it("is false when the api's record does not parse", () => {
      expect(leavesWithheldEnvValuesBlank(sdlWithEnv(["TOKEN="]), "services: [unclosed")).toBe(false);
    });
  });

  describe(isStoredSdlRedeployable.name, () => {
    it("accepts an sdl whose values are withheld as references, which configure resolves", () => {
      expect(isStoredSdlRedeployable('version: "2.0"\nservices:\n  web:\n    image: nginx\n    env:\n      - "TOKEN=ac-secret://s0_e0"\n')).toBe(true);
    });

    it("accepts an sdl carrying real values", () => {
      expect(isStoredSdlRedeployable('version: "2.0"\nservices:\n  web:\n    image: nginx\n    env:\n      - "TOKEN=abc"\n')).toBe(true);
    });

    it("rejects an sdl whose value was blanked away", () => {
      expect(isStoredSdlRedeployable('version: "2.0"\nservices:\n  web:\n    image: nginx\n    env:\n      - "TOKEN="\n')).toBe(false);
    });

    it("accepts an sdl whose blank value sits beside a reference, since the api blanked values only before it sealed any", () => {
      expect(isStoredSdlRedeployable(sdlWithEnv(["TOKEN=ac-secret://s0_e0", "VAEURLS="]))).toBe(true);
    });

    it("rejects an sdl that does not parse", () => {
      expect(isStoredSdlRedeployable("services: [")).toBe(false);
    });
  });

  describe(mayHaveEnvValuesBlankedAway.name, () => {
    it("is true for a blank value in a copy carrying no reference", () => {
      expect(mayHaveEnvValuesBlankedAway(sdlWithEnv(["ENABLE_MANAGER=true", "VAEURLS="]))).toBe(true);
    });

    it("is true for a blank value in another service", () => {
      expect(mayHaveEnvValuesBlankedAway(sdlWithTwoServices(["TOKEN=kept"], ["OTHER="]))).toBe(true);
    });

    it("is false for a copy carrying a reference, since the api blanked values only before it sealed any", () => {
      expect(mayHaveEnvValuesBlankedAway(sdlWithEnv(["TOKEN=ac-secret://s0_e0", "VAEURLS="]))).toBe(false);
    });

    it("is false for a copy that leaves no value blank", () => {
      expect(mayHaveEnvValuesBlankedAway(sdlWithEnv(["TOKEN=a-real-token"]))).toBe(false);
    });

    it("does not treat a bare name as blank, because it inherits from the host environment", () => {
      expect(mayHaveEnvValuesBlankedAway(sdlWithEnv(["INHERITED_FROM_HOST"]))).toBe(false);
    });

    it("is false for a copy that does not parse", () => {
      expect(mayHaveEnvValuesBlankedAway("services: [unclosed")).toBe(false);
    });
  });

  describe(isStoredSdlSelfContained.name, () => {
    it("accepts an sdl whose env values are all present", () => {
      expect(isStoredSdlSelfContained(sdlWithEnv(["TOKEN=a-real-token"]))).toBe(true);
    });

    it("accepts an sdl that declares no env at all", () => {
      expect(isStoredSdlSelfContained(sdlWithoutEnv())).toBe(true);
    });

    it("rejects an sdl whose values were withheld as references", () => {
      expect(isStoredSdlSelfContained(sdlWithEnv(["TOKEN=ac-secret://s0_e0"]))).toBe(false);
    });

    it("rejects an sdl whose env values are all blank", () => {
      expect(isStoredSdlSelfContained(sdlWithEnv(["TOKEN="]))).toBe(false);
    });

    it("rejects an sdl whose blank value sits beside a real one", () => {
      expect(isStoredSdlSelfContained(sdlWithEnv(["TOKEN=", "REGION=us-east-1"]))).toBe(false);
    });

    it("rejects an sdl whose blank value sits in another service", () => {
      expect(isStoredSdlSelfContained(sdlWithTwoServices(["TOKEN=kept"], ["OTHER="]))).toBe(false);
    });

    it("accepts an sdl declaring only host-inherited env vars, which the api stores unredacted", () => {
      expect(isStoredSdlSelfContained(sdlWithEnv(["INHERITED_FROM_HOST"]))).toBe(true);
    });

    it("rejects an sdl that does not parse", () => {
      expect(isStoredSdlSelfContained("services: [unclosed")).toBe(false);
    });
  });

  function sdlWithEnv(env: string[]) {
    return ["version: '2.0'", "services:", "  web:", "    image: nginx", "    env:", ...env.map(entry => `      - "${entry}"`)].join("\n");
  }

  function sdlWithTwoServices(webEnv: string[], apiEnv: string[]) {
    return [
      "version: '2.0'",
      "services:",
      "  web:",
      "    image: nginx",
      "    env:",
      ...webEnv.map(entry => `      - "${entry}"`),
      "  api:",
      "    image: node",
      "    env:",
      ...apiEnv.map(entry => `      - "${entry}"`)
    ].join("\n");
  }

  function sdlWithoutEnv() {
    return ["version: '2.0'", "services:", "  web:", "    image: nginx"].join("\n");
  }

  function sdlWithCredentials(password: string) {
    return [
      "version: '2.0'",
      "services:",
      "  web:",
      "    image: nginx",
      "    credentials:",
      "      host: docker.io",
      "      username: someone",
      `      password: "${password}"`
    ].join("\n");
  }
});
