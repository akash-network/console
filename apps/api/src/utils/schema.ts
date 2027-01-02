import { z } from "@hono/zod-openapi";

import { isValidBech32Address } from "./addresses";

export const AkashAddressSchema = z.string().refine(val => isValidBech32Address(val, "akash"), { message: "Invalid address" });
export const AkashValidatorAddressSchema = z.string().refine(val => isValidBech32Address(val, "akashvaloper"), { message: "Invalid address" });

/** zod-to-openapi derives `^d+$` for bigint from an unescaped template literal, so the pattern is declared here, and it excludes the zero `.positive()` rejects. */
/** The chain stores a dseq as a uint64 and refuses a larger one, which would otherwise surface as a 500. */
export const MAX_DSEQ = 2n ** 64n - 1n;

/** The chain database stores heights and sequences as int4, and comparing one with a fraction scans the whole table instead of its index. */
export const MAX_INT4 = 2 ** 31 - 1;

export const DseqSchema = z.coerce
  .bigint()
  .positive()
  .max(MAX_DSEQ)
  .transform(val => val.toString())
  .openapi({ pattern: "^0*[1-9]\\d*$" });
