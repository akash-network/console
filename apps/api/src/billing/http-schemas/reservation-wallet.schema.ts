import { z } from "@hono/zod-openapi";

export const ReservationWalletParamsSchema = z.object({ reservationId: z.guid() });

export const ReservationWalletResponseSchema = z.object({
  data: z.object({
    id: z.number(),
    address: z.string(),
    reservationId: z.string()
  })
});

export type ReservationWalletResponse = z.infer<typeof ReservationWalletResponseSchema>;

export const ReservationFundingRequestSchema = z.object({
  data: z.object({
    stripeInvoiceId: z.string().min(1).max(255),
    amountCents: z.number().int().positive(),
    fundedBy: z.string().min(1).max(255)
  })
});

const ReservationFundingSchema = z.object({
  id: z.string(),
  reservationId: z.string(),
  stripeInvoiceId: z.string(),
  address: z.string(),
  amountCents: z.number(),
  status: z.enum(["pending", "landed"]),
  txHash: z.string().nullable(),
  fundedBy: z.string(),
  createdAt: z.string()
});

export const ReservationFundingResponseSchema = z.object({ data: ReservationFundingSchema });
export const ReservationFundingListResponseSchema = z.object({ data: z.array(ReservationFundingSchema) });

export type ReservationFundingRequest = z.infer<typeof ReservationFundingRequestSchema>;
export type ReservationFundingResponse = z.infer<typeof ReservationFundingResponseSchema>;
export type ReservationFundingListResponse = z.infer<typeof ReservationFundingListResponseSchema>;
