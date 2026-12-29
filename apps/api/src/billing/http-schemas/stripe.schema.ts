import { z } from "@hono/zod-openapi";
import { differenceInDays } from "date-fns";

import { isoDateTime } from "@src/core/lib/iso-date-time/iso-date-time";
import { isSupportedTimeZone } from "@src/utils/date/date";

export const SetupIntentQuerySchema = z.object({
  cardOnly: z
    .enum(["true", "false"])
    .optional()
    .transform(value => value === "true")
    .openapi({
      type: "string",
      enum: ["true", "false"],
      description: "Set to `true` to allow only a card on the SetupIntent. By default it also allows Link.",
      example: "true"
    })
});

export const SetupIntentResponseSchema = z.object({
  data: z.object({
    clientSecret: z.string().nullable()
  })
});

export const PaymentMethodMarkAsDefaultInputSchema = z.object({
  data: z.object({
    id: z.string()
  })
});

const hasCardOrLink = (data: { card?: unknown; link?: unknown }) => Boolean(data.card || data.link);
const cardOrLinkError = { message: "At least one of card or link must be provided" };

export const PaymentMethodDetailsSchema = z.object({
  type: z.string(),
  validated: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  card: z
    .object({
      brand: z.string().nullable(),
      last4: z.string().nullable(),
      exp_month: z.number(),
      exp_year: z.number(),
      funding: z.string().nullable().optional(),
      country: z.string().nullable().optional(),
      network: z.string().nullable().optional(),
      three_d_secure_usage: z
        .object({
          supported: z.boolean().nullable().optional()
        })
        .nullable()
        .optional()
    })
    .nullable()
    .optional(),
  link: z
    .object({
      email: z.string().nullable().optional()
    })
    .nullable()
    .optional(),
  billing_details: z
    .object({
      address: z
        .object({
          city: z.string().nullable(),
          country: z.string().nullable(),
          line1: z.string().nullable(),
          line2: z.string().nullable(),
          postal_code: z.string().nullable(),
          state: z.string().nullable()
        })
        .nullable()
        .optional(),
      email: z.string().nullable().optional(),
      name: z.string().nullable().optional(),
      phone: z.string().nullable().optional()
    })
    .optional()
});

export const PaymentMethodSchema = PaymentMethodDetailsSchema.extend({ id: z.string() }).refine(hasCardOrLink, cardOrLinkError);

export const PaymentMethodsResponseSchema = z.object({
  data: z.array(PaymentMethodSchema)
});

export const PaymentMethodResponseSchema = z.object({
  data: PaymentMethodSchema
});

export const PaymentRefusalsResponseSchema = z.object({
  data: z.object({
    refusedPaymentMethodIds: z.array(z.string()),
    pausedUntil: isoDateTime().nullable()
  })
});

export const ConfirmPaymentRequestSchema = z.object({
  data: z.object({
    userId: z.string(),
    paymentMethodId: z.string(),
    amount: z.number().gte(20, "Amount must be greater or equal to $20"),
    awaitResolved: z.boolean().optional(),
    idempotencyKey: z.guid().optional()
  })
});

export const TransactionStatusSchema = z.enum(["created", "pending", "requires_action", "succeeded", "failed", "refunded", "canceled"]);

export const PaymentIntentResultSchema = z.object({
  success: z.boolean(),
  requiresAction: z.boolean().optional(),
  clientSecret: z.string().optional(),
  paymentIntentId: z.string().optional(),
  transactionId: z.string(),
  transactionStatus: TransactionStatusSchema.optional()
});

export const ConfirmPaymentResponseSchema = z.object({
  data: PaymentIntentResultSchema
});

export const ApplyCouponRequestSchema = z.object({
  data: z.object({
    couponId: z.string(),
    userId: z.string(),
    awaitResolved: z.boolean().optional()
  })
});

export const ApplyCouponResponseSchema = z.object({
  data: z.object({
    amountAdded: z.number().optional(),
    transactionId: z.string().optional(),
    transactionStatus: TransactionStatusSchema.optional(),
    error: z
      .object({
        message: z.string(),
        code: z.string().optional(),
        type: z.string().optional()
      })
      .optional()
  })
});

export const TransactionSchema = z.object({
  id: z.string(),
  type: z.enum(["payment_intent", "coupon_claim", "manual_credit", "affiliate_commission"]),
  amount: z.number(),
  /** Cumulative amount refunded on this transaction, in cents. */
  amountRefunded: z.number(),
  /** First-purchase bonus credited with this payment, in cents. */
  bonusAmount: z.number().optional(),
  currency: z.string(),
  status: z.string(),
  created: z.number(),
  cardBrand: z.string().nullable().optional(),
  cardLast4: z.string().nullable().optional(),
  stripeInvoiceId: z.string().nullable().optional(),
  receiptUrl: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  /** The member who made the transaction, null when the initiating account no longer exists. */
  initiatedBy: z
    .object({
      id: z.string(),
      username: z.string().nullable(),
      email: z.string().nullable()
    })
    .nullable()
    .optional(),
  /** The `idempotencyKey` the client confirmed this payment with, so it can tell what became of an attempt that never answered. */
  attemptKey: z.string().nullable().optional(),
  /** A payment is recorded as failed even when Stripe never answered, and its webhook can still settle one that names no payment intent. */
  mayStillCharge: z.boolean().optional()
});

export const FirstPurchaseBonusResponseSchema = z.object({
  data: z.object({
    eligible: z.boolean(),
    endsAt: isoDateTime().nullable().optional().openapi({ description: "When the offer ends, null when it lasts until the first purchase." })
  })
});

export type FirstPurchaseBonusResponse = z.infer<typeof FirstPurchaseBonusResponseSchema>;

export const CustomerTransactionsResponseSchema = z.object({
  data: z.object({
    transactions: z.array(TransactionSchema),
    totalCount: z.number(),
    hasMore: z.boolean()
  })
});

const dateRangeSchema = {
  startDate: isoDateTime().openapi({
    description: "Start date for filtering transactions (inclusive)",
    example: "2025-01-01T00:00:00Z"
  }),
  endDate: isoDateTime().openapi({
    description: "End date for filtering transactions (inclusive)",
    example: "2025-01-02T00:00:00Z"
  })
};

const dateRangeCheck = (data: { startDate?: string; endDate?: string }) => {
  if (!data.startDate || !data.endDate) {
    return true;
  }

  const start = new Date(data.startDate);
  const end = new Date(data.endDate);

  return start <= end && differenceInDays(end, start) <= 366;
};

const dateRangeErrorMessage = "Date range cannot exceed 366 days and startDate must be before endDate";

export const CustomerTransactionsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).optional().openapi({
      type: "number",
      minimum: 1,
      maximum: 100,
      description: "Number of transactions to return",
      example: 100,
      default: 100
    }),
    offset: z.coerce.number().int().min(0).optional().openapi({
      type: "number",
      minimum: 0,
      description: "Number of transactions to skip for pagination",
      example: 0,
      default: 0
    }),
    startDate: dateRangeSchema.startDate.optional(),
    endDate: dateRangeSchema.endDate.optional()
  })
  .refine(dateRangeCheck, {
    message: dateRangeErrorMessage
  });

export const CustomerTransactionsCsvExportQuerySchema = z
  .object({
    timezone: z.string().refine(isSupportedTimeZone, { message: "Invalid IANA timezone" }).openapi({
      description: "Timezone for date formatting in the CSV",
      example: "America/New_York"
    }),
    ...dateRangeSchema
  })
  .refine(dateRangeCheck, {
    message: dateRangeErrorMessage
  });

export const ValidatePaymentMethodRequestSchema = z.object({
  data: z.object({
    paymentMethodId: z.string().openapi({}),
    paymentIntentId: z.string().openapi({})
  })
});

export const ValidatePaymentMethodResponseSchema = z.object({
  success: z.boolean()
});

export const RemovePaymentMethodParamsSchema = z.object({
  paymentMethodId: z.string().openapi({
    param: {
      name: "paymentMethodId",
      in: "path"
    },
    description: "The unique identifier of the payment method to remove",
    example: "pm_1234567890"
  })
});

export type SetupIntentQuery = z.output<typeof SetupIntentQuerySchema>;
export type SetupIntentResponse = z.infer<typeof SetupIntentResponseSchema>;
export type PaymentMethodMarkAsDefaultInput = z.infer<typeof PaymentMethodMarkAsDefaultInputSchema>;
export type PaymentMethod = z.infer<typeof PaymentMethodSchema>;
export type PaymentMethodsResponse = z.infer<typeof PaymentMethodsResponseSchema>;
export type PaymentMethodResponse = z.infer<typeof PaymentMethodResponseSchema>;
export type PaymentRefusalsResponse = z.infer<typeof PaymentRefusalsResponseSchema>;
export type ConfirmPaymentRequest = z.infer<typeof ConfirmPaymentRequestSchema>;
export type PaymentIntentResult = z.infer<typeof PaymentIntentResultSchema>;
export type ConfirmPaymentResponse = z.infer<typeof ConfirmPaymentResponseSchema>;
export type ApplyCouponRequest = z.infer<typeof ApplyCouponRequestSchema>;
export type Transaction = z.infer<typeof TransactionSchema>;
