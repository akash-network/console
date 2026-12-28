import type { Types } from "@amplitude/analytics-browser";

import { redactUrlTokens } from "@src/utils/redactUrlTokens/redactUrlTokens";

/** Wraps the transport because Amplitude's own page enrichment runs after every plugin added here and writes the page address back. */
export function createLinkTokenRedactionPlugin(): Types.EnrichmentPlugin {
  return {
    name: "link-token-redaction",
    type: "enrichment",
    setup: async config => {
      const transport = config.transportProvider;
      config.transportProvider = {
        send: (serverUrl, payload, ...options) => transport.send(serverUrl, redactTokens(payload), ...options)
      };
    }
  };
}

function redactTokens<T>(payload: T): T {
  return JSON.parse(JSON.stringify(payload), (_, value) => (typeof value === "string" ? redactUrlTokens(value) : value));
}
