import type { z } from "@hono/zod-openapi";

/** Spelled as code point ranges rather than Unicode properties because its OpenAPI `pattern` is compiled without the `u` flag. */
// eslint-disable-next-line no-control-regex
const WITHOUT_CONTROL_CHARACTERS = /^[^\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]*$/;

/** Postgres rejects a NUL byte in any text parameter, so free text that reaches a query has to be refused before it does. */
export function readableLine(schema: z.ZodString): z.ZodString {
  return schema.regex(WITHOUT_CONTROL_CHARACTERS, "The text cannot contain control characters");
}
