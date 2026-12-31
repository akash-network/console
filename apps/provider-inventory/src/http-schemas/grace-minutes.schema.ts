import { z } from "@hono/zod-openapi";

const MAX_GRACE_MINUTES = 24 * 60;

export const GraceMinutesSchema = z
  .preprocess(value => (value === "" ? undefined : value), z.coerce.number().int().min(0).max(MAX_GRACE_MINUTES).default(0))
  .openapi({
    description:
      "Also count providers without a fresh stream whose last known good state is at most this many minutes old, using their stored inventory; 0 counts only fresh streams",
    example: 180,
    type: "integer"
  });
