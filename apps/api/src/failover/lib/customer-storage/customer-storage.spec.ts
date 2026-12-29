import { describe, expect, it } from "vitest";

import { hasCustomerStorage } from "./customer-storage";

const EPHEMERAL = "{ size: 1Gi }";
const PERSISTENT = "[{ size: 1Gi }, { name: data, size: 10Gi, attributes: { persistent: true, class: beta3 } }]";

describe(hasCustomerStorage.name, () => {
  it.each([
    { storage: "one volume that does not persist", web: EPHEMERAL, expected: false },
    { storage: "a volume marked as not persistent", web: "[{ name: shm, size: 1Gi, attributes: { persistent: false, class: ram } }]", expected: false },
    { storage: "a persistent volume", web: PERSISTENT, expected: true },
    { storage: "a persistent volume marked in quotes", web: '[{ name: data, size: 1Gi, attributes: { persistent: "true" } }]', expected: true }
  ])("answers $expected for a service with $storage", ({ web, expected }) => {
    expect(hasCustomerStorage(sdlOf({ web }))).toBe(expected);
  });

  it("looks at every service", () => {
    expect(hasCustomerStorage(sdlOf({ web: EPHEMERAL, db: PERSISTENT }))).toBe(true);
  });

  it("does not count the volume Console's own log collector buffers logs in", () => {
    expect(hasCustomerStorage(sdlOf({ web: EPHEMERAL, "web-log-collector": PERSISTENT }))).toBe(false);
  });

  it("counts a customer's service that only looks like a log collector", () => {
    expect(hasCustomerStorage(sdlOf({ web: EPHEMERAL, "my-log-collector": PERSISTENT }))).toBe(true);
  });

  it.each([
    { state: "is not valid yaml", sdl: "services: [" },
    { state: "is empty", sdl: "" },
    { state: "names a profile it does not define", sdl: sdlOf({ web: EPHEMERAL }).replace("profile: web", "profile: other") }
  ])("counts a definition that $state as storing data", ({ sdl }) => {
    expect(hasCustomerStorage(sdl)).toBe(true);
  });

  function sdlOf(storageByService: Record<string, string>) {
    const names = Object.keys(storageByService);

    return [
      'version: "2.0"',
      "services:",
      ...names.map(name => `  ${name}: { image: nginx }`),
      "profiles:",
      "  compute:",
      ...names.map(name => `    ${name}: { resources: { cpu: { units: 1 }, memory: { size: 1Gi }, storage: ${storageByService[name]} } }`),
      "deployment:",
      ...names.map(name => `  ${name}: { dcloud: { profile: ${name}, count: 1 } }`)
    ].join("\n");
  }
});
