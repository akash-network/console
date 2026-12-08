import { z } from "zod";

/** Left unset in some environments, where what it configures stays off instead of failing the boot. */
export function unsetWhenEmpty<T extends z.ZodType>(schema: T): z.ZodPreprocess<z.ZodOptional<T>> {
  return z.preprocess(value => (value === "" ? undefined : value), schema.optional());
}
