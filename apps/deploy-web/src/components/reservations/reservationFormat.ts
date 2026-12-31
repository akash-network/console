import type { TeamReservation, TeamReservationInvoice } from "@src/queries/useTeamReservationsQuery";

const DAY_MS = 24 * 60 * 60 * 1000;

export type InvoiceBadge = { label: string; variant: "success" | "secondary" | "destructive" | "outline" };

export function formatCents(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: cents % 100 === 0 ? 0 : 2 }).format(cents / 100);
}

/** Dates are shown in UTC: a term ends on a calendar day, the same for every viewer. */
export function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function daysOverdue(invoice: Pick<TeamReservationInvoice, "status" | "dueDate">, now: Date): number {
  if (invoice.status !== "open" || !invoice.dueDate) return 0;
  return Math.max(0, Math.floor((now.getTime() - new Date(invoice.dueDate).getTime()) / DAY_MS));
}

/** Every status the API sends has its own case: a status added there fails to compile here until it gets a badge. */
export function invoiceBadge(invoice: Pick<TeamReservationInvoice, "status" | "dueDate" | "prepaid">, now: Date): InvoiceBadge {
  if (invoice.prepaid) return { label: "Prepaid", variant: "secondary" };
  const status = invoice.status;
  switch (status) {
    case "paid":
      return { label: "Paid", variant: "success" };
    case "uncollectible":
      return { label: "Uncollectible", variant: "destructive" };
    case "open": {
      const overdue = daysOverdue(invoice, now);
      if (overdue > 0) return { label: `${overdue} ${overdue === 1 ? "day" : "days"} overdue`, variant: "destructive" };
      return { label: "Due", variant: "outline" };
    }
    default: {
      const unhandled: never = status;
      throw new Error(`No badge for invoice status ${String(unhandled)}`);
    }
  }
}

/** endsAt names the term's last day, so the term runs until the midnight UTC after it. */
export function termEnd(endsAt: string): Date {
  const lastDay = new Date(endsAt);
  return new Date(Date.UTC(lastDay.getUTCFullYear(), lastDay.getUTCMonth(), lastDay.getUTCDate() + 1));
}

export function hasStarted(startsAt: string, now: Date): boolean {
  return new Date(startsAt).getTime() <= now.getTime();
}

export function hasEnded(endsAt: string, now: Date): boolean {
  return termEnd(endsAt).getTime() <= now.getTime();
}

/** Whole calendar months from today (UTC) to the term's last day; the page and the capacity request both count this way. */
export function monthsLeft(endsAt: string, now: Date): number {
  const end = new Date(endsAt);
  return (end.getUTCFullYear() - now.getUTCFullYear()) * 12 + (end.getUTCMonth() - now.getUTCMonth()) - (end.getUTCDate() < now.getUTCDate() ? 1 : 0);
}

/** Whole months left, or days in the last month; "Ended" once the term is over. */
export function timeLeft(endsAt: string, now: Date): string {
  if (hasEnded(endsAt, now)) return "Ended";
  const months = monthsLeft(endsAt, now);
  if (months >= 1) return `${months} ${months === 1 ? "month" : "months"}`;
  const days = Math.ceil((termEnd(endsAt).getTime() - now.getTime()) / DAY_MS);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

export function describeHardware(reservation: Pick<TeamReservation, "gpuCount" | "gpuModel">): string {
  return `${reservation.gpuCount}× ${reservation.gpuModel}`;
}

export function formatGpuCount(count: number): string {
  return `${count} ${count === 1 ? "GPU" : "GPUs"}`;
}

/** "until" while the term runs, "starts" before it does: an upcoming reservation can't be used yet. */
export function describeTerm(reservation: Pick<TeamReservation, "startsAt" | "endsAt">, now: Date): string {
  return hasStarted(reservation.startsAt, now) ? `until ${formatDay(reservation.endsAt)}` : `starts ${formatDay(reservation.startsAt)}`;
}

/** A provider's name, else the host of its URI, else its address: chain providers often have no name set. */
export function reservedProviderName(provider: { name?: string | null; hostUri?: string | null } | undefined, address: string): string {
  const name = provider?.name?.trim();
  if (name) return name;
  try {
    return provider?.hostUri ? new URL(provider.hostUri).hostname : address;
  } catch {
    return address;
  }
}

/** The time the page renders at, read once per render so every row agrees. */
export function useNow(): Date {
  return new Date();
}
