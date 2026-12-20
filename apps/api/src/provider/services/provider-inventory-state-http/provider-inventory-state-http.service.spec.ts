import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProviderConfig } from "@src/provider/providers/config.provider";
import { MAX_OWNERS_PER_REQUEST, ProviderInventoryStateHttpService } from "./provider-inventory-state-http.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { createProviderState, createProviderUptime, createProviderUptimeDetail } from "@test/seeders/provider-state.seeder";

const INVENTORY_URL = "http://provider-inventory:3092";

describe(ProviderInventoryStateHttpService.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("findProviderStates", () => {
    it("lists every tracked provider when no owners are given", async () => {
      const state = createProviderState();
      const { service, fetchMock } = setup({ responses: [{ body: { data: [state] } }] });

      const states = await service.findProviderStates();

      expect(states).toEqual([state]);
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(new URL(`${INVENTORY_URL}/v1/providers`), { signal: expect.any(AbortSignal) });
    });

    it("asks for the given owners only", async () => {
      const owners = [createAkashAddress(), createAkashAddress()];
      const { service, fetchMock } = setup({ responses: [{ body: { data: [] } }] });

      await service.findProviderStates(owners);

      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(new URL(`${INVENTORY_URL}/v1/providers?owners=${owners.join("%2C")}`), expect.anything());
    });

    it("splits more owners than provider inventory accepts at once across requests and joins the answers", async () => {
      const owners = Array.from({ length: MAX_OWNERS_PER_REQUEST + 1 }, () => createAkashAddress());
      const [firstState, lastState] = [createProviderState({ owner: owners[0] }), createProviderState({ owner: owners[MAX_OWNERS_PER_REQUEST] })];
      const { service, fetchMock } = setup({ responses: [{ body: { data: [firstState] } }, { body: { data: [lastState] } }] });

      const states = await service.findProviderStates(owners);

      expect(states).toEqual([firstState, lastState]);
      expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).searchParams.get("owners"))).toEqual([
        owners.slice(0, MAX_OWNERS_PER_REQUEST).join(","),
        owners[MAX_OWNERS_PER_REQUEST]
      ]);
      expect(MAX_OWNERS_PER_REQUEST).toBe(200);
    });

    it("asks nothing for an empty list of owners", async () => {
      const { service, fetchMock } = setup({ responses: [] });

      expect(await service.findProviderStates([])).toEqual([]);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("rejects when provider inventory answers with an error status", async () => {
      const { service } = setup({ responses: [{ body: { message: "boom" }, status: 500 }] });

      await expect(service.findProviderStates()).rejects.toThrow("Provider inventory returned 500 for /v1/providers");
    });

    it("rejects a body that does not match the provider state contract", async () => {
      const { service } = setup({ responses: [{ body: { data: [{ owner: "akash1provider", isOnline: "yes" }] } }] });

      await expect(service.findProviderStates()).rejects.toThrow();
    });

    it("gives up after the configured timeout", async () => {
      const { service, fetchMock } = setup({ responses: [{ body: { data: [] } }], timeoutMs: 1234 });
      const timeoutSpy = vi.spyOn(AbortSignal, "timeout");

      await service.findProviderStates();

      expect(timeoutSpy).toHaveBeenCalledWith(1234);
      expect(fetchMock).toHaveBeenCalledWith(expect.any(URL), { signal: timeoutSpy.mock.results[0].value });
    });
  });

  describe("findProviderState", () => {
    it("reads the provider's current state", async () => {
      const state = createProviderState();
      const { service, fetchMock } = setup({ responses: [{ body: state }] });

      expect(await service.findProviderState(state.owner)).toEqual(state);
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(new URL(`${INVENTORY_URL}/v1/providers/${state.owner}/inventory`), expect.anything());
    });

    it("answers null for a provider the inventory does not track", async () => {
      const { service } = setup({ responses: [{ body: { message: "not found" }, status: 404 }] });

      expect(await service.findProviderState(createAkashAddress())).toBeNull();
    });

    it("rejects when provider inventory fails", async () => {
      const { service } = setup({ responses: [{ body: { message: "boom" }, status: 503 }] });

      await expect(service.findProviderState("akash1provider")).rejects.toThrow("Provider inventory returned 503 for /v1/providers/akash1provider/inventory");
    });
  });

  describe("findProviderUptimes", () => {
    it("lists the uptime of every tracked provider", async () => {
      const uptimes = [createProviderUptime(), createProviderUptime({ uptime1d: null, uptime7d: null, uptime30d: null })];
      const { service, fetchMock } = setup({ responses: [{ body: { providers: uptimes } }] });

      expect(await service.findProviderUptimes()).toEqual(uptimes);
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(new URL(`${INVENTORY_URL}/v1/provider-uptime`), expect.anything());
    });
  });

  describe("findProviderUptime", () => {
    it("reads the provider's uptime and 24-hour timeline", async () => {
      const uptime = createProviderUptimeDetail({ timeline: [{ checkDate: "2026-01-01T00:15:00.000Z", isOnline: false }] });
      const { service, fetchMock } = setup({ responses: [{ body: uptime }] });

      expect(await service.findProviderUptime(uptime.owner)).toEqual(uptime);
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(new URL(`${INVENTORY_URL}/v1/providers/${uptime.owner}/uptime`), expect.anything());
    });

    it("answers null for a provider the inventory does not track", async () => {
      const { service } = setup({ responses: [{ body: { message: "not found" }, status: 404 }] });

      expect(await service.findProviderUptime(createAkashAddress())).toBeNull();
    });
  });

  function setup(input: { responses: { body: unknown; status?: number }[]; timeoutMs?: number }) {
    const config: ProviderConfig = {
      PROVIDER_UPTIME_GRACE_PERIOD_MINUTES: 180,
      PROVIDER_INVENTORY_API_URL: INVENTORY_URL,
      PROVIDER_INVENTORY_REQUEST_TIMEOUT_MS: input.timeoutMs ?? 10_000
    };
    const fetchMock = vi.spyOn(globalThis, "fetch");
    input.responses.forEach(({ body, status }) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status: status ?? 200 })));

    return { service: new ProviderInventoryStateHttpService(config), fetchMock };
  }
});
