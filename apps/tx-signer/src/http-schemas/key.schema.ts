import { z } from "zod";

import { SeedVersionSchema } from "@src/lib/seed-version/seed-version";

const SHA256_DIGEST_BYTES = 32;

const DerivedKeyRefSchema = z.object({
  derivationIndex: z.number().int().nonnegative(),
  seedVersion: SeedVersionSchema
});

/** Whole groups only, because Node decodes a base64 text cut short to other bytes instead of refusing it. */
const Sha256DigestSchema = z
  .string()
  .regex(/^(?:[A-Za-z0-9+/]{4}){10}[A-Za-z0-9+/]{3}=$/, { message: "A digest is 32 bytes in base64" })
  .refine(digest => Buffer.from(digest, "base64").length === SHA256_DIGEST_BYTES, { message: "A digest is 32 bytes in base64" });

export const DerivedPublicKeyRequestInputSchema = z.object({ data: DerivedKeyRefSchema });

export const DerivedPublicKeyResponseOutputSchema = z.object({ data: z.object({ publicKey: z.string() }) });

export const DerivedSignatureRequestInputSchema = z.object({ data: DerivedKeyRefSchema.extend({ digest: Sha256DigestSchema }) });

export const DerivedSignatureResponseOutputSchema = z.object({ data: z.object({ signature: z.string() }) });

export type DerivedPublicKeyRequestInput = z.infer<typeof DerivedPublicKeyRequestInputSchema>;
export type DerivedPublicKeyResponseOutput = z.infer<typeof DerivedPublicKeyResponseOutputSchema>;
export type DerivedSignatureRequestInput = z.infer<typeof DerivedSignatureRequestInputSchema>;
export type DerivedSignatureResponseOutput = z.infer<typeof DerivedSignatureResponseOutputSchema>;
