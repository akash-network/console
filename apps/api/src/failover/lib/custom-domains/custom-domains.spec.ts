import { describe, expect, it } from "vitest";

import { customDomainsOf } from "./custom-domains";

describe(customDomainsOf.name, () => {
  it("names every domain with the service that answers to it", () => {
    expect(customDomainsOf(sdlOf({ web: ["example.com", "WWW.Example.com "], api: ["api.example.com"] }))).toEqual([
      { service: "web", domain: "example.com" },
      { service: "web", domain: "www.example.com" },
      { service: "api", domain: "api.example.com" }
    ]);
  });

  it("names a domain once when several services or ports answer to it", () => {
    expect(customDomainsOf(sdlOf({ web: ["example.com", "example.com"], api: ["example.com"] }))).toEqual([{ service: "web", domain: "example.com" }]);
  });

  it("names a domain several services answer to with the one that was asked for", () => {
    expect(customDomainsOf(sdlOf({ web: ["example.com", "web.example.com"], api: ["example.com"] }), ["api"])).toEqual([
      { service: "api", domain: "example.com" }
    ]);
  });

  it.each(["*.example.com", "localhost", "example.com/path", "example.com?x=1", "exa mple.com", "https://example.com", "1.2.3.4", `${"a".repeat(64)}.com`, ""])(
    "leaves out %j, which is not a plain hostname",
    domain => {
      expect(customDomainsOf(sdlOf({ web: [domain] }))).toEqual([]);
    }
  );

  it("finds none for services that expose nothing or accept any host", () => {
    expect(customDomainsOf("services: { worker: { image: a }, web: { image: b, expose: [{ port: 80 }] } }")).toEqual([]);
  });

  it.each(["version: '2.0'", "", "services: ["])("finds none in %j, which defines no services", sdl => {
    expect(customDomainsOf(sdl)).toEqual([]);
  });

  it.each([
    "services: { web: { expose: { accept: [example.com] } } }",
    "services: { web: { expose: [{ accept: example.com }] } }",
    "services: { web: { expose: [null] } }",
    "services: { web: null }"
  ])("finds none in %j, whose services aren't shaped like a definition's", sdl => {
    expect(customDomainsOf(sdl)).toEqual([]);
  });

  function sdlOf(acceptByService: Record<string, string[]>) {
    return JSON.stringify({
      services: Object.fromEntries(Object.entries(acceptByService).map(([name, accept]) => [name, { image: "nginx", expose: [{ port: 80, accept }] }]))
    });
  }
});
