import type { MiddlewareHandler } from "hono";

import { runWithRequestSignal } from "@src/db/request-query-cancellation";

/** A client that hangs up mid-request (console-api giving up at its timeout) cancels the statements the request still has running. */
export const cancelQueriesOnRequestAbort: MiddlewareHandler = (c, next) => runWithRequestSignal(c.req.raw.signal, next);
