import { z } from "@hono/zod-openapi";

import { WITHOUT_CONTROL_CHARACTERS } from "@src/http-schemas/provider.schema";

const MAX_LISTED_ADDRESSES = 200;
const MAX_ADDRESS_LENGTH = 128;

export const CommaSeparatedAddressesSchema = z
  .string()
  .transform(value =>
    value
      .split(",")
      .map(address => address.trim())
      .filter(address => address.length > 0)
  )
  .pipe(
    z
      .array(z.string().max(MAX_ADDRESS_LENGTH).regex(WITHOUT_CONTROL_CHARACTERS, "Addresses must not contain control characters"))
      .min(1)
      .max(MAX_LISTED_ADDRESSES)
  );
