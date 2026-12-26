import type { InternalAxiosRequestConfig } from "axios";

import { PROXY_API_BASE_URL } from "@src/services/auth/auth/interceptors";

export const RESERVATION_HEADER_NAME = "x-reservation-id";

/**
 * The reservation one browser tab deploys on. Its API calls name it, and the API then signs them with the reservation's
 * wallet; with none named, they act through the team's wallet as before.
 */
export class TabReservation {
  #reservationId: string | undefined;

  get reservationId(): string | undefined {
    return this.#reservationId;
  }

  show(reservationId: string | undefined): void {
    this.#reservationId = reservationId;
  }
}

export function createTabReservationInterceptor(tabReservation: TabReservation) {
  return (config: InternalAxiosRequestConfig): InternalAxiosRequestConfig => {
    const { reservationId } = tabReservation;
    if (reservationId && config.baseURL === PROXY_API_BASE_URL) config.headers.set(RESERVATION_HEADER_NAME, reservationId);

    return config;
  };
}

export function createTabReservationFetch(tabReservation: TabReservation, fetchImpl: typeof fetch): typeof fetch {
  return (input, init) => {
    const { reservationId } = tabReservation;
    if (!reservationId) return fetchImpl(input, init);

    const headers = new Headers(init?.headers);
    headers.set(RESERVATION_HEADER_NAME, reservationId);

    return fetchImpl(input, { ...init, headers });
  };
}
