import { z } from "@hono/zod-openapi";

const EARLIEST_WINDOW_TIME = Date.UTC(1970, 0, 1);

/** Postgres has no year zero and nothing past 9999, so a time outside this range would fail its timestamptz or date cast instead of being refused. */
const END_OF_WINDOW_TIMES = Date.UTC(9999, 11, 31);

const OUT_OF_RANGE_MESSAGE = "Must be at or after 1970-01-01T00:00:00Z and before 9999-12-31T00:00:00Z";

function isRepresentableWindowTime(value: string) {
  const time = Date.parse(value);
  return time >= EARLIEST_WINDOW_TIME && time < END_OF_WINDOW_TIMES;
}

export const WindowTimeSchema = z.iso.datetime({ offset: true }).refine(isRepresentableWindowTime, OUT_OF_RANGE_MESSAGE);

export const WindowDateSchema = z.iso.date().refine(isRepresentableWindowTime, OUT_OF_RANGE_MESSAGE);
