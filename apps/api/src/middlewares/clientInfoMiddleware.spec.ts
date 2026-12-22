import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import { type ClientInfoContextVariables, clientInfoMiddleware } from "./clientInfoMiddleware";

describe("clientInfoMiddleware", () => {
  it("reads the visitor's country and region from Cloudflare's location headers, upper-cased", async () => {
    const clientInfo = await setup({ headers: { "cf-connecting-ip": "203.0.113.7", "cf-ipcountry": " ua ", "cf-region-code": " kr " } });

    expect(clientInfo).toEqual(expect.objectContaining({ ip: "203.0.113.7", location: { countryCode: "UA", regionCode: "KR" } }));
  });

  it("leaves the location unknown when Cloudflare sent no or blank location headers", async () => {
    expect((await setup({ headers: {} }))?.location).toEqual({ countryCode: undefined, regionCode: undefined });
    expect((await setup({ headers: { "cf-ipcountry": " ", "cf-region-code": "" } }))?.location).toEqual({ countryCode: undefined, regionCode: undefined });
  });

  it("falls back to the socket address when no Cloudflare ip is forwarded", async () => {
    expect((await setup({ headers: {} }))?.ip).toBe("10.0.0.1");
  });

  it("reads the browser id from its cookie, among the other cookies", async () => {
    const clientInfo = await setup({ headers: { cookie: "cf_clearance=abc; unleash-session-id=3f2b1c9a-8d4e-4b7a-9c1d-5e6f7a8b9c0d; theme=dark" } });

    expect(clientInfo?.browserId).toBe("3f2b1c9a-8d4e-4b7a-9c1d-5e6f7a8b9c0d");
  });

  it("lower-cases the browser id, so one browser is stored one way", async () => {
    const clientInfo = await setup({ headers: { cookie: "unleash-session-id=3F2B1C9A-8D4E-4B7A-9C1D-5E6F7A8B9C0D" } });

    expect(clientInfo?.browserId).toBe("3f2b1c9a-8d4e-4b7a-9c1d-5e6f7a8b9c0d");
  });

  it.each([
    "theme=dark",
    "unleash-session-id=",
    "unleash-session-id=12345",
    "unleash-session-id=x3f2b1c9a-8d4e-4b7a-9c1d-5e6f7a8b9c0d",
    "unleash-session-id=3f2b1c9a-8d4e-4b7a-9c1d-5e6f7a8b9c0dx"
  ])("leaves the browser id unknown for the cookie header %s", async cookie => {
    const clientInfo = await setup({ headers: { cookie } });

    expect(clientInfo?.ip).toBe("10.0.0.1");
    expect(clientInfo?.browserId).toBeUndefined();
  });

  async function setup(input: { headers: Record<string, string> }) {
    const app = new Hono<{ Variables: ClientInfoContextVariables }>();
    app.use(clientInfoMiddleware);
    app.get("/", c => c.json(c.var.clientInfo ?? null));

    const response = await app.request("/", { headers: input.headers }, { incoming: { socket: { remoteAddress: "10.0.0.1" } } });

    return (await response.json()) as ClientInfoContextVariables["clientInfo"];
  }
});
