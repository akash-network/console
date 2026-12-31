import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { formatDay, termEnd } from "./reservationFormat";

export const PREVIEW_DAYS = 30;
export const ENDING_NOTICE_DAYS = 60;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOURS_PER_DAY = 24;
const LOWEST_UTILIZATION = 0.35;
const UTILIZATION_SPREAD = 30;
/** Nothing reports usage past a reservation yet, and a made-up overage would trigger the alert on nothing. */
const NO_USAGE_BEYOND_RESERVATION = 0;

export type DailyUsage = { day: string; usedGpuHours: number; reservedGpuHours: number };
export type ProviderUsage = { providerAddress: string; gpuModel: string; gpuCount: number; usedGpuHours: number; share: number };
export type UsagePreview = {
  reservedGpuHours: number;
  usedGpuHours: number;
  idleGpuHours: number;
  beyondGpuHours: number;
  reservedGpuHoursPerDay: number;
  days: DailyUsage[];
  providers: ProviderUsage[];
};

export type PreviewResult<T> = { data: T; isPreview: boolean };

export type AlertState = "OK" | "TRIGGERED";
export type ReservationAlertPreview = { id: "idle" | "beyond" | "ending"; name: string; when: string; status: AlertState };

/** Usage, idle hours and overage have no API yet, so a preview derives them from the real reservation. */
export function previewUsage(reservations: TeamReservation[], now: Date): UsagePreview {
  const today = utcDayOf(now);
  const dayStarts = Array.from({ length: PREVIEW_DAYS }, (_, index) => today - (PREVIEW_DAYS - 1 - index) * DAY_MS);
  const perReservation = reservations.map(reservation => dailyUsageOf(reservation, dayStarts));
  const days = dayStarts.map((dayStart, index) => ({
    day: new Date(dayStart).toISOString().slice(0, 10),
    usedGpuHours: sum(perReservation.map(usage => usage[index].used)),
    reservedGpuHours: sum(perReservation.map(usage => usage[index].reserved))
  }));
  const reservedGpuHours = sum(days.map(day => day.reservedGpuHours));
  const usedGpuHours = sum(days.map(day => day.usedGpuHours));

  return {
    reservedGpuHours,
    usedGpuHours,
    idleGpuHours: reservedGpuHours - usedGpuHours,
    beyondGpuHours: NO_USAGE_BEYOND_RESERVATION,
    reservedGpuHoursPerDay: sum(reservations.map(reservation => reservation.gpuCount * HOURS_PER_DAY)),
    days,
    providers: usageByProvider(reservations, perReservation)
  };
}

/** Reservation alerts have no API yet, so their states are derived from the previewed usage and the real term. */
export function previewAlerts(reservations: TeamReservation[], usage: UsagePreview, now: Date): ReservationAlertPreview[] {
  const nextEnd = [...reservations].map(({ endsAt }) => endsAt).sort()[0];
  const noticeAt = nextEnd ? utcDayOf(new Date(nextEnd)) - ENDING_NOTICE_DAYS * DAY_MS : Infinity;

  return [
    { id: "idle", name: "Idle GPUs", when: "A reserved GPU sits idle for 24 hours", status: hasIdleGpuDay(usage) ? "TRIGGERED" : "OK" },
    { id: "beyond", name: "Usage beyond reservation", when: "Anything runs past your reserved GPUs", status: usage.beyondGpuHours > 0 ? "TRIGGERED" : "OK" },
    {
      id: "ending",
      name: "Reservation ending",
      when: nextEnd ? `${ENDING_NOTICE_DAYS} days before ${formatDay(nextEnd)}` : `${ENDING_NOTICE_DAYS} days before the term ends`,
      status: now.getTime() >= noticeAt ? "TRIGGERED" : "OK"
    }
  ];
}

/** No API reports usage per reservation yet, so the page reads previewUsage through this hook until one does. */
export function useReservationUsagePreview(reservations: TeamReservation[], now: Date): PreviewResult<UsagePreview> {
  return { data: previewUsage(reservations, now), isPreview: true };
}

/** No API stores reservation alerts yet, so the page reads previewAlerts through this hook until one does. */
export function useReservationAlertsPreview(reservations: TeamReservation[], usage: UsagePreview, now: Date): PreviewResult<ReservationAlertPreview[]> {
  return { data: previewAlerts(reservations, usage, now), isPreview: true };
}

/** One GPU idle for 24 hours is 24 idle GPU-hours in a day, so a day with that many idle triggers the alert. */
function hasIdleGpuDay(usage: UsagePreview): boolean {
  return usage.days.some(day => day.reservedGpuHours - day.usedGpuHours >= HOURS_PER_DAY);
}

function dailyUsageOf(reservation: TeamReservation, dayStarts: number[]): { used: number; reserved: number }[] {
  const startsAt = utcDayOf(new Date(reservation.startsAt));
  const endsAt = termEnd(reservation.endsAt).getTime();
  const seed = seedOf(reservation.id);

  return dayStarts.map((dayStart, index) => {
    if (dayStart < startsAt || dayStart >= endsAt) return { used: 0, reserved: 0 };
    const reserved = reservation.gpuCount * HOURS_PER_DAY;
    const utilization = LOWEST_UTILIZATION + ((seed + index * 7) % UTILIZATION_SPREAD) / 100;
    return { used: Math.round(reserved * utilization), reserved };
  });
}

function usageByProvider(reservations: TeamReservation[], perReservation: { used: number; reserved: number }[][]): ProviderUsage[] {
  const byProvider = new Map<string, ProviderUsage & { reservedGpuHours: number }>();
  reservations.forEach((reservation, index) => {
    const key = `${reservation.providerAddress} ${reservation.gpuModel}`;
    const current = byProvider.get(key) ?? {
      providerAddress: reservation.providerAddress,
      gpuModel: reservation.gpuModel,
      gpuCount: 0,
      usedGpuHours: 0,
      reservedGpuHours: 0,
      share: 0
    };
    current.gpuCount += reservation.gpuCount;
    current.usedGpuHours += sum(perReservation[index].map(day => day.used));
    current.reservedGpuHours += sum(perReservation[index].map(day => day.reserved));
    byProvider.set(key, current);
  });

  return [...byProvider.values()].map(({ reservedGpuHours, ...provider }) => ({
    ...provider,
    share: reservedGpuHours > 0 ? provider.usedGpuHours / reservedGpuHours : 0
  }));
}

function utcDayOf(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function seedOf(text: string): number {
  return [...text].reduce((total, character) => total + character.charCodeAt(0), 0);
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
