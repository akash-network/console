import { z } from "@hono/zod-openapi";

export const TeamReservationSchema = z.object({
  id: z.string(),
  providerAddress: z.string(),
  gpuModel: z.string(),
  gpuCount: z.number().int(),
  startsAt: z.string().openapi({ description: "First day of the term, YYYY-MM-DD" }),
  endsAt: z.string().openapi({ description: "Last day of the term, YYYY-MM-DD" }),
  monthlyFeeCents: z.number().int()
});

export const TeamReservationInvoiceSchema = z.object({
  id: z.string(),
  reservationId: z.string(),
  number: z.string().nullable(),
  status: z.enum(["open", "paid", "uncollectible"]),
  prepaid: z.boolean().openapi({ description: "A month the prepayment covers: paid from the deposit, nothing to pay" }),
  amountDueCents: z.number().int(),
  amountRemainingCents: z.number().int(),
  createdAt: z.string(),
  dueDate: z.string().nullable(),
  payUrl: z.string().nullable().openapi({ description: "Stripe's page to pay or download the invoice" })
});

export const TeamReservationsResponseSchema = z.object({ data: z.array(TeamReservationSchema) });
export const TeamReservationInvoicesResponseSchema = z.object({ data: z.array(TeamReservationInvoiceSchema) });

export type TeamReservation = z.infer<typeof TeamReservationSchema>;
export type TeamReservationInvoice = z.infer<typeof TeamReservationInvoiceSchema>;
export type TeamReservationsResponse = z.infer<typeof TeamReservationsResponseSchema>;
export type TeamReservationInvoicesResponse = z.infer<typeof TeamReservationInvoicesResponseSchema>;
