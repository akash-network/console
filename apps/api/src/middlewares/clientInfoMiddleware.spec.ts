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

  async function setup(input: { headers: Record<string, string> }) {
    const app = new Hono<{ Variables: ClientInfoContextVariables }>();
    app.use(clientInfoMiddleware);
    app.get("/", c => c.json(c.var.clientInfo ?? null));

    const response = await app.request("/", { headers: input.headers }, { incoming: { socket: { remoteAddress: "10.0.0.1" } } });

    return (await response.json()) as ClientInfoContextVariables["clientInfo"];
  }
});
