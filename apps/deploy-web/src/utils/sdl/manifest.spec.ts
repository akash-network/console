import { type SDLInput, yaml } from "@akashnetwork/chain-sdk/web";
import { describe, expect, it } from "vitest";

import { generateManifest, validateSDL } from "./manifest";

const HELLO_WORLD_SDL = `---
version: "2.0"
services:
  web:
    image: nginx
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 0.1
        memory:
          size: 512Mi
        storage:
          size: 1Gi
  placement:
    dcloud:
      pricing:
        web:
          denom: uact
          amount: 1000
deployment:
  web:
    dcloud:
      profile: web
      count: 1
`;

describe("SDL manifest selection", () => {
  it("preserves the tier requirement in a verification placement", () => {
    const input = placementWithTier(2);
    expect(validateSDL(input) ?? []).toEqual([]);
    const result = generateManifest(input);
    if (!result.ok) throw new Error(JSON.stringify(result.value));
    expect(result.value.groupSpecs[0].requirements?.verification?.minTier).toBe(2);
  });

  it("reports an invalid verification tier without falling back to an unrestricted deployment", () => {
    const input = placementWithTier(99);
    expect(validateSDL(input)?.length).toBeGreaterThan(0);
    expect(generateManifest(input).ok).toBeFalsy();
  });

  it("leaves a standard placement unrestricted", () => {
    const input = yaml.raw<SDLInput>(HELLO_WORLD_SDL);
    expect(validateSDL(input) ?? []).toEqual([]);
    const result = generateManifest(input);
    if (!result.ok) throw new Error(JSON.stringify(result.value));
    expect(result.value.groupSpecs[0].requirements?.verification).toBeUndefined();
  });
});

function placementWithTier(tier: number) {
  return yaml.raw<SDLInput>(HELLO_WORLD_SDL.replace("      pricing:", `      verification:\n        min_tier: ${tier}\n      pricing:`));
}
