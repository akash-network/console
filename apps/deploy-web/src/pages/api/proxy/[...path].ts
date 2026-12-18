import {
  ACTIVE_ORGANIZATION_HEADER_NAME,
  expireActiveOrganizationCookie,
  hasDuplicateActiveOrganizationCookie,
  readActiveOrganizationCookie,
  readActiveOrganizationHeader
} from "@src/lib/active-organization/active-organization-cookie";
import { defineApiHandler } from "@src/lib/nextjs/defineApiHandler/defineApiHandler";
import { sentryTraceToW3C } from "@src/services/error-handler/error-handler.service";

/** Assistant turns stream for up to 90 seconds on the API side, past the proxy's default 60 second cut-off. */
const ASSISTANT_TURN_PATH = /^\/v1\/assistant\/conversations\/[^/]+\/(messages|client-tool-results)(\?|$)/;
const ASSISTANT_TURN_TIMEOUT_MS = 150_000;

const CLIENT_LOCATION_HEADERS = ["cf-ipcountry", "cf-region-code"] as const;

export default defineApiHandler({
  route: "/api/proxy/[...path]",
  async handler({ req, res, services, session }) {
    services.logger.info({ event: "PROXY_API_REQUEST", url: req.url });
    const url = req.url?.replace(/^\/api\/proxy\//, "/") || "";

    const headers: Record<string, string> = {
      "cf-connecting-ip": String(req.headers["cf-connecting-ip"] || req.socket.remoteAddress || "")
    };
    for (const name of CLIENT_LOCATION_HEADERS) {
      const value = req.headers[name];
      if (typeof value === "string" && value) headers[name] = value;
    }
    if (req.headers["sentry-trace"]) {
      const traceparent = sentryTraceToW3C(req.headers["sentry-trace"] as string);
      if (traceparent) headers["traceparent"] = traceparent;
    } else if (req.headers["traceparent"]) {
      headers["traceparent"] = req.headers["traceparent"] as string;
    }

    if (req.headers["baggage"]) {
      headers["baggage"] = req.headers["baggage"] as string;
    }

    const cookiesToForward = req.headers.cookie
      ?.split(";")
      .map(c => c.trim())
      .filter(c => c.startsWith("cf_clearance=") || c.startsWith("unleash-session-id="));

    if (cookiesToForward?.length) {
      headers.cookie = cookiesToForward.join("; ");
    }

    if (session?.accessToken) {
      headers.authorization = `Bearer ${session.accessToken}`;
    }

    const consoleLocation = new URL(services.privateConfig.AUTH0_BASE_URL);
    if (hasDuplicateActiveOrganizationCookie(req.headers.cookie, consoleLocation)) {
      services.logger.warn({ event: "DUPLICATE_ACTIVE_ORGANIZATION_COOKIE_REFUSED" });
      expireActiveOrganizationCookie(res, consoleLocation);
    }

    const activeOrganizationId =
      readActiveOrganizationHeader(req.headers[ACTIVE_ORGANIZATION_HEADER_NAME]) ?? readActiveOrganizationCookie(req.headers.cookie, consoleLocation);
    if (activeOrganizationId) {
      headers[ACTIVE_ORGANIZATION_HEADER_NAME] = activeOrganizationId;
    }

    await services.proxyRequest(req, res, {
      target: services.apiUrlService.getBaseApiUrlFor(services.privateConfig.NEXT_PUBLIC_MANAGED_WALLET_NETWORK_ID) + url,
      headers,
      omitRequestHeaders: [ACTIVE_ORGANIZATION_HEADER_NAME],
      timeout: ASSISTANT_TURN_PATH.test(url) ? ASSISTANT_TURN_TIMEOUT_MS : undefined,
      onError: error => {
        services.logger.error({ event: "PROXY_API_REQUEST_ERROR", error });
      }
    });
  }
});

export const config = {
  api: {
    externalResolver: true,
    bodyParser: false
  }
};
