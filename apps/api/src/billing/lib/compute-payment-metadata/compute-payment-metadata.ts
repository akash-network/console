import type { StripeTransactionOutput } from "@src/billing/repositories";

/** Inference payments share the Stripe account under a product of their own, so this value tells the two apart in Stripe's reports. */
export const COMPUTE_PRODUCT = "compute";

export function computePaymentMetadataOf(transaction: Pick<StripeTransactionOutput, "id" | "userId" | "organizationId">): Record<string, string> {
  return {
    internal_transaction_id: transaction.id,
    product: COMPUTE_PRODUCT,
    organization_id: transaction.organizationId,
    ...(transaction.userId && { user_id: transaction.userId })
  };
}
