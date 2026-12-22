import type { RequestTerm } from "@src/components/gpu-requests/gpuQuoteDraft/gpuQuoteCatalog";
import type { DraftAnswers } from "@src/components/gpu-requests/gpuQuoteDraft/gpuQuoteDraft";
import { answersForGpuModel } from "@src/components/gpu-requests/gpuQuoteDraft/gpuQuoteDraft";
import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { formatDay, termEnd } from "./reservationFormat";

export type CapacityRequestPrefill = { initialAnswers: DraftAnswers; initialTerm: RequestTerm; note: string };

const TERMS_BY_MONTHS: [number, RequestTerm][] = [
  [24, "24_months"],
  [12, "12_months"],
  [6, "6_months"]
];

/** The request form offers fixed terms, so more capacity asks for the longest one that doesn't outlast the reservation. */
export function capacityRequestPrefill(reservation: TeamReservation, now: Date): CapacityRequestPrefill {
  const monthsLeft = wholeMonthsBetween(now, termEnd(reservation.endsAt));
  const term = TERMS_BY_MONTHS.find(([months]) => monthsLeft >= months)?.[1] ?? "month_to_month";

  return {
    initialAnswers: { ...answersForGpuModel(reservation.gpuModel), gpuCount: reservation.gpuCount },
    initialTerm: term,
    note: `Starts from your reservation of ${reservation.gpuCount}× ${reservation.gpuModel} until ${formatDay(reservation.endsAt)}.`
  };
}

function wholeMonthsBetween(from: Date, to: Date): number {
  const months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
  return to.getUTCDate() < from.getUTCDate() ? months - 1 : months;
}
