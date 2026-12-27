import type { InternalAxiosRequestConfig } from "axios";
import { AxiosHeaders } from "axios";
import { describe, expect, it, vi } from "vitest";

import { PROXY_API_BASE_URL } from "@src/services/auth/auth/interceptors";
import { createTabReservationFetch, createTabReservationInterceptor, RESERVATION_HEADER_NAME, TabReservation } from "./tab-reservation";

describe(TabReservation.name, () => {
  it("names no reservation until the tab shows one", () => {
    expect(new TabReservation().reservationId).toBeUndefined();
  });

  it("names the reservation the tab shows, and none once it shows none", () => {
    const tabReservation = new TabReservation();

    tabReservation.show("reservation-a");
    expect(tabReservation.reservationId).toBe("reservation-a");

    tabReservation.show(undefined);
    expect(tabReservation.reservationId).toBeUndefined();
  });

  describe("createTabReservationInterceptor", () => {
    it("names the tab's reservation on a call to the API proxy", () => {
      const { interceptor, tabReservation } = setup();
      tabReservation.show("reservation-a");

      const config = interceptor(requestTo(PROXY_API_BASE_URL));

      expect(config.headers.get(RESERVATION_HEADER_NAME)).toBe("reservation-a");
    });

    it("names no reservation while the tab shows none", () => {
      const { interceptor } = setup();

      const config = interceptor(requestTo(PROXY_API_BASE_URL));

      expect(config.headers.has(RESERVATION_HEADER_NAME)).toBe(false);
    });

    it("never names the reservation to another host", () => {
      const { interceptor, tabReservation } = setup();
      tabReservation.show("reservation-a");

      const config = interceptor(requestTo("https://provider.example"));

      expect(config.headers.has(RESERVATION_HEADER_NAME)).toBe(false);
    });
  });

  describe("createTabReservationFetch", () => {
    it("names the tab's reservation and keeps the call's own headers", async () => {
      const { tabReservation, fetchImpl, proxiedFetch } = setup();
      tabReservation.show("reservation-a");

      await proxiedFetch("/v1/deployments", { headers: { "x-organization-id": "team-a" } });

      const headers = new Headers(fetchImpl.mock.calls[0][1]?.headers);
      expect(headers.get(RESERVATION_HEADER_NAME)).toBe("reservation-a");
      expect(headers.get("x-organization-id")).toBe("team-a");
    });

    it("passes the call through untouched while the tab shows no reservation", async () => {
      const { fetchImpl, proxiedFetch } = setup();
      const init = { headers: { "x-organization-id": "team-a" } };

      await proxiedFetch("/v1/deployments", init);

      expect(fetchImpl).toHaveBeenCalledWith("/v1/deployments", init);
    });
  });

  function requestTo(baseURL: string): InternalAxiosRequestConfig {
    return { baseURL, headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  }

  function setup() {
    const tabReservation = new TabReservation();
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null));

    return {
      tabReservation,
      fetchImpl,
      interceptor: createTabReservationInterceptor(tabReservation),
      proxiedFetch: createTabReservationFetch(tabReservation, fetchImpl)
    };
  }
});
