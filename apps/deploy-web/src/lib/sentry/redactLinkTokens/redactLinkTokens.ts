import type { Breadcrumb, Event } from "@sentry/nextjs";

import { REDACTED, redactUrlTokens } from "@src/utils/redactUrlTokens/redactUrlTokens";

/** Sentry spreads the query of the page that loaded into its span, one attribute per parameter. */
const TOKEN_ATTRIBUTES = ["token", "code", "state"];

type SpanLike = { description?: string; data?: Record<string, unknown> };

/** Navigation, fetch and xhr breadcrumbs record full URLs, fragment and query included. */
export function redactBreadcrumbTokens(breadcrumb: Breadcrumb): Breadcrumb {
  return {
    ...breadcrumb,
    ...(breadcrumb.message !== undefined && { message: redactUrlTokens(breadcrumb.message) }),
    ...(breadcrumb.data && { data: redactStrings(breadcrumb.data) })
  };
}

/** Errors and transactions carry the page URL, the transaction name and span URLs. */
export function redactEventTokens<T extends Event>(event: T): T {
  return {
    ...event,
    ...(event.transaction !== undefined && { transaction: redactUrlTokens(event.transaction) }),
    ...(event.request && { request: redactRequest(event.request) }),
    ...(event.spans && { spans: event.spans.map(redactSpan) }),
    ...(event.contexts?.trace?.data && {
      contexts: { ...event.contexts, trace: { ...event.contexts.trace, data: redactAttributes(event.contexts.trace.data) } }
    })
  };
}

function redactRequest(request: NonNullable<Event["request"]>): NonNullable<Event["request"]> {
  return {
    ...request,
    ...(request.url !== undefined && { url: redactUrlTokens(request.url) }),
    ...(typeof request.query_string === "string" && { query_string: redactUrlTokens(request.query_string) }),
    ...(request.headers && { headers: redactStrings(request.headers) })
  };
}

function redactSpan<T extends SpanLike>(span: T): T {
  return {
    ...span,
    ...(span.description !== undefined && { description: redactUrlTokens(span.description) }),
    ...(span.data && { data: redactAttributes(span.data) })
  };
}

function redactAttributes<T extends Record<string, unknown>>(attributes: T): T {
  return Object.fromEntries(
    Object.entries(redactStrings(attributes)).map(([name, value]) => [name, TOKEN_ATTRIBUTES.includes(name) && value !== undefined ? REDACTED : value])
  ) as T;
}

function redactStrings<T extends Record<string, unknown>>(data: T): T {
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, typeof value === "string" ? redactUrlTokens(value) : value])) as T;
}
