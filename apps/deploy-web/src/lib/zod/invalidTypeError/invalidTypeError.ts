import type { z } from "zod";

/** zod 4 dropped `invalid_type_error`; this keeps its zod 3 scope, so a missing value still falls back to the default "Required". */
export function invalidTypeError(message: string): z.core.$ZodErrorMap {
  return issue => (issue.code === "invalid_type" && issue.input !== undefined ? message : undefined);
}
