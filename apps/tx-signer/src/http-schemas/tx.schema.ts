import { z } from "zod";

import { DERIVED_WALLET_MESSAGE_TYPE_URLS, FUNDING_WALLET_MESSAGE_TYPE_URLS } from "@src/config/message-urls.config";
import { SeedVersionSchema } from "@src/lib/seed-version/seed-version";

export const SignAndBroadcastFundingRequestInputSchema = z.object({
  data: z.object({
    messages: z
      .array(
        z.object({
          typeUrl: z.enum(FUNDING_WALLET_MESSAGE_TYPE_URLS),
          value: z.string()
        })
      )
      .min(1),
    granteeDerivationIndex: z.number().int().nonnegative().optional(),
    granteeSeedVersion: SeedVersionSchema.optional()
  })
});

export const SignAndBroadcastDerivedRequestInputSchema = z.object({
  data: z.object({
    derivationIndex: z.number().int().nonnegative(),
    seedVersion: SeedVersionSchema.optional(),
    messages: z
      .array(
        z.object({
          typeUrl: z.enum(DERIVED_WALLET_MESSAGE_TYPE_URLS),
          value: z.string()
        })
      )
      .min(1),
    options: z
      .object({
        fee: z.object({
          granter: z.string()
        })
      })
      .optional()
  })
});

export const SignAndBroadcastResponseOutputSchema = z.object({
  data: z
    .object({
      code: z.number(),
      hash: z.string(),
      rawLog: z.string()
    })
    .passthrough()
});

export const MAX_TX_HASHES_PER_REQUEST = 500;

/** Stored and compared in the uppercase hex a node indexes a transaction under. */
const TxHashSchema = z
  .string()
  .regex(/^[0-9a-fA-F]{64}$/, { message: "A transaction hash is 64 hex characters" })
  .transform(hash => hash.toUpperCase());

export const FindUnrecordedTransactionsRequestInputSchema = z.object({
  data: z.object({
    hashes: z.array(TxHashSchema).min(1).max(MAX_TX_HASHES_PER_REQUEST)
  })
});

export const FindUnrecordedTransactionsResponseOutputSchema = z.object({
  data: z.object({
    hashes: z.array(z.string())
  })
});

export type FindUnrecordedTransactionsRequestInput = z.infer<typeof FindUnrecordedTransactionsRequestInputSchema>;
export type FindUnrecordedTransactionsResponseOutput = z.infer<typeof FindUnrecordedTransactionsResponseOutputSchema>;
export type SignAndBroadcastFundingRequestInput = z.infer<typeof SignAndBroadcastFundingRequestInputSchema>;
export type SignAndBroadcastDerivedRequestInput = z.infer<typeof SignAndBroadcastDerivedRequestInputSchema>;
export type SignAndBroadcastResponseOutput = z.infer<typeof SignAndBroadcastResponseOutputSchema>;
