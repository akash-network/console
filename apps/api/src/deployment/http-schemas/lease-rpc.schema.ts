import { z } from "@hono/zod-openapi";

import { FallbackListCursorSchema, MAX_FALLBACK_LIST_LIMIT } from "@src/deployment/http-schemas/deployment-rpc.schema";
import { DseqSchema, MAX_INT4 } from "@src/utils/schema";

const LeaseIdSchema = z.object({
  owner: z.string(),
  dseq: DseqSchema,
  gseq: z.number(),
  oseq: z.number(),
  provider: z.string(),
  bseq: z.number()
});

const PriceSchema = z.object({
  denom: z.string(),
  amount: z.string()
});

const LeaseSchema = z.object({
  id: LeaseIdSchema,
  state: z.string(),
  price: PriceSchema,
  created_at: z.string(),
  closed_on: z.string(),
  reason: z.string().optional()
});

const EscrowAccountIdSchema = z.object({
  scope: z.string(),
  xid: z.string()
});

const EscrowPaymentIdSchema = z.object({
  aid: EscrowAccountIdSchema,
  xid: z.string()
});

const EscrowPaymentStateSchema = z.object({
  owner: z.string(),
  state: z.string(),
  rate: PriceSchema,
  balance: PriceSchema,
  unsettled: PriceSchema,
  withdrawn: PriceSchema
});

const EscrowPaymentSchema = z.object({
  id: EscrowPaymentIdSchema,
  state: EscrowPaymentStateSchema
});

const LeaseWithEscrowSchema = z.object({
  lease: LeaseSchema,
  escrow_payment: EscrowPaymentSchema
});

const PaginationSchema = z.object({
  next_key: z.string().nullable(),
  total: z.string()
});

export const FallbackLeaseListQuerySchema = z.object({
  "filters.owner": z.string().optional(),
  "filters.dseq": z.string().optional(),
  "filters.gseq": z.coerce.number().int().min(0).max(MAX_INT4).optional(),
  "filters.oseq": z.coerce.number().int().min(0).max(MAX_INT4).optional(),
  "filters.provider": z.string().optional(),
  "filters.state": z.string().optional(),
  "pagination.offset": z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  "pagination.limit": z.coerce
    .number()
    .int()
    .min(0)
    .optional()
    .transform(limit => (limit === undefined ? undefined : Math.min(limit, MAX_FALLBACK_LIST_LIMIT))),
  "pagination.key": FallbackListCursorSchema.optional(),
  "pagination.count_total": z
    .string()
    .optional()
    .transform(val => val === "true"),
  "pagination.reverse": z.coerce.boolean().optional()
});

export const FallbackLeaseListResponseSchema = z.object({
  leases: z.array(LeaseWithEscrowSchema),
  pagination: PaginationSchema
});

export type FallbackLeaseListQuery = z.infer<typeof FallbackLeaseListQuerySchema>;
export type FallbackLeaseListResponse = z.infer<typeof FallbackLeaseListResponseSchema>;
