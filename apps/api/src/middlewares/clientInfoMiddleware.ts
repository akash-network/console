import type { LoggerService } from "@akashnetwork/logging";
import { createOtelLogger } from "@akashnetwork/logging/otel";
import { getConnInfo } from "@hono/node-server/conninfo";
import crypto from "crypto";
import type { Context, Next } from "hono";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";

export type ClientInfoContextVariables = {
  clientInfo?: {
    ip: string;
    userAgent: string | undefined;
    fingerprint: string | undefined;
    browserId: string | undefined;
    location: ClientLocation;
  };
};

/** Read from the visitor location headers Cloudflare adds at the edge, `XX` and `T1` included as they come. */
export type ClientLocation = {
  countryCode: string | undefined;
  regionCode: string | undefined;
};

/** The web app sets this cookie for feature flag stickiness, and it outlives a change of network. */
const BROWSER_ID_COOKIE_NAME = "unleash-session-id";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let logger: LoggerService | undefined;
export const clientInfoMiddleware = createMiddleware<{
  Variables: ClientInfoContextVariables;
}>(async (c: Context, next: Next) => {
  if (!c.env) {
    return next();
  }

  try {
    const info = getConnInfo(c);
    const ip = c.req.header("cf-connecting-ip") || info.remote.address;
    const userAgent = c.req.header("User-Agent");
    const accept = c.req.header("Accept");
    const acceptEncoding = c.req.header("Accept-Encoding");
    const acceptLanguage = c.req.header("Accept-Language");

    const fingerprintSource = [ip, userAgent, accept, acceptEncoding, acceptLanguage].join("");
    const fingerprint = crypto.createHash("sha256").update(fingerprintSource).digest("hex");

    c.set("clientInfo", {
      ip: ip,
      userAgent: userAgent,
      fingerprint: fingerprint,
      browserId: readBrowserId(c),
      location: {
        countryCode: c.req.header("cf-ipcountry")?.trim().toUpperCase() || undefined,
        regionCode: c.req.header("cf-region-code")?.trim().toUpperCase() || undefined
      }
    });
  } catch (error) {
    logger ??= createOtelLogger({ context: "clientInfoMiddleware" });
    logger.error({ error });
  } finally {
    await next();
  }
});

function readBrowserId(c: Context): string | undefined {
  const browserId = getCookie(c, BROWSER_ID_COOKIE_NAME)?.toLowerCase();

  return browserId && UUID_PATTERN.test(browserId) ? browserId : undefined;
}
