"use client";
import type { FC } from "react";
import { Badge, Card, Skeleton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@akashnetwork/ui/components";

import { SettingsSection } from "@src/components/layout/SettingsSection/SettingsSection";
import { useReservationInvoicesQuery, useTeamReservationsQuery } from "@src/queries/useTeamReservationsQuery";
import { formatCents, formatDay, invoiceBadge, useNow } from "./reservationFormat";

export const DEPENDENCIES = { useTeamReservationsQuery, useReservationInvoicesQuery, useNow };

type Props = { dependencies?: typeof DEPENDENCIES };

/** A team without a reservation, or with the flag off, sees nothing here: its Billing page stays as it was. */
export const ReservationInvoicesView: FC<Props> = ({ dependencies: d = DEPENDENCIES }) => {
  const { data: reservations, isError: reservationsFailed } = d.useTeamReservationsQuery();
  const { data: invoices, isLoading, isError: invoicesFailed } = d.useReservationInvoicesQuery();
  const isError = reservationsFailed || invoicesFailed;

  // A failed reservations request isn't a team without a reservation: hiding the section would hide an unpaid invoice.
  if (!reservations?.length && !reservationsFailed) return null;

  const now = d.useNow();

  return (
    <SettingsSection title="Reservation invoices">
      <Card className="overflow-hidden rounded-xl shadow-none">
        {isLoading ? (
          <div className="flex flex-col gap-3 p-5">
            <Skeleton className="h-4 w-64" />
            <Skeleton className="h-4 w-48" />
          </div>
        ) : isError ? (
          <p className="p-5 text-sm text-muted-foreground">{"Couldn't load your reservation invoices. Refresh the page to try again."}</p>
        ) : !invoices?.length ? (
          <p className="p-5 text-sm text-muted-foreground">{"No invoices yet. Each month's invoice shows here once it's sent, due 30 days later."}</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Invoice</TableHead>
                  <TableHead>Issued</TableHead>
                  <TableHead>Due</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invoices.map(invoice => {
                  const badge = invoiceBadge(invoice, now);
                  const isOpenAndNotCoveredByDeposit = invoice.status === "open" && !invoice.prepaid;
                  return (
                    <TableRow key={invoice.id}>
                      <TableCell className="whitespace-nowrap font-mono text-[13px]">{invoice.number ?? "-"}</TableCell>
                      <TableCell className="whitespace-nowrap">{formatDay(invoice.createdAt)}</TableCell>
                      <TableCell className="whitespace-nowrap">{invoice.dueDate ? formatDay(invoice.dueDate) : "-"}</TableCell>
                      <TableCell>
                        <Badge variant={badge.variant} className="whitespace-nowrap">
                          {badge.label}
                        </Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right font-medium">
                        {formatCents(invoice.amountDueCents)}
                        {isOpenAndNotCoveredByDeposit && invoice.amountRemainingCents < invoice.amountDueCents && (
                          <span className="block text-xs font-normal text-muted-foreground">{formatCents(invoice.amountRemainingCents)} left</span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        {invoice.payUrl && (
                          <a href={invoice.payUrl} target="_blank" rel="noopener noreferrer" className="font-medium underline-offset-4 hover:underline">
                            {isOpenAndNotCoveredByDeposit ? "Pay" : "View"}
                          </a>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>
      <p className="mt-2 text-xs text-muted-foreground">{"Paid by card on Stripe's page, or by bank transfer to the account on the invoice."}</p>
    </SettingsSection>
  );
};
