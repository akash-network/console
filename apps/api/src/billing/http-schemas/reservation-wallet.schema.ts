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
