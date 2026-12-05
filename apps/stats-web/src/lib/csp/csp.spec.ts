import { afterEach, describe, expect, it, vi } from "bun:test";

import {
  buildContentSecurityPolicy,
  type ContentSecurityPolicyInput,
  getContentSecurityPolicyHeaderName,
  getContentSecurityPolicyReportHeaders,
  isSampledForViolationReports,
  toOrigin,
  toSentrySecurityReportUri,
  VIOLATION_REPORT_SAMPLE_RATE
} from "./csp";

describe("csp", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("toOrigin", () => {
    it("reduces a URL with a path to a bare origin", () => {
      expect(toOrigin("https://features-edge.akash.network/api/frontend")).toBe("https://features-edge.akash.network");
      expect(toOrigin("https://2d6f725d@o877251.ingest.sentry.io/4504")).toBe("https://o877251.ingest.sentry.io");
    });

    it("returns undefined for relative, empty, or invalid values", () => {
      expect(toOrigin("/api-mainnet")).toBeUndefined();
      expect(toOrigin("")).toBeUndefined();
      expect(toOrigin(undefined)).toBeUndefined();
      expect(toOrigin("not a url")).toBeUndefined();
    });
  });

  describe("toSentrySecurityReportUri", () => {
    it("builds a Sentry security report URI from the browser DSN", () => {
      expect(toSentrySecurityReportUri("https://publicKey@o877251.ingest.sentry.io/4504")).toBe(
        "https://o877251.ingest.sentry.io/api/4504/security/?sentry_key=publicKey"
      );
    });

    it("preserves a self-hosted Sentry base path", () => {
      expect(toSentrySecurityReportUri("https://publicKey@sentry.example.com/sentry/4504")).toBe(
        "https://sentry.example.com/sentry/api/4504/security/?sentry_key=publicKey"
      );
    });

    it("returns undefined for relative, empty, or invalid values", () => {
      expect(toSentrySecurityReportUri("/sentry-dsn")).toBeUndefined();
      expect(toSentrySecurityReportUri("")).toBeUndefined();
      expect(toSentrySecurityReportUri(undefined)).toBeUndefined();
      expect(toSentrySecurityReportUri("not a url")).toBeUndefined();
    });
  });

  describe("buildContentSecurityPolicy", () => {
    it("includes origins derived from the provided env values", () => {
      const { connectSrc } = setup({
        mainnetApiUrl: "https://console-api.akash.network",
        unleashFrontendApiUrl: "https://features-edge.akash.network/api/frontend",
        sentryDsn: "https://key@o877251.ingest.sentry.io/4504"
      });

      expect(connectSrc).toContain("https://console-api.akash.network");
      expect(connectSrc).toContain("https://features-edge.akash.network");
      expect(connectSrc).toContain("https://o877251.ingest.sentry.io");
    });

    it("excludes origins that were not provided", () => {
      const { connectSrc } = setup({ mainnetApiUrl: "https://console-api.akash.network" });

      expect(connectSrc).not.toContain("https://console-api-sandbox.akash.network");
      expect(connectSrc).not.toContain("https://features-edge.akash.network");
    });

    it("does not leak relative api urls into connect-src", () => {
      const { connectSrc } = setup({ mainnetApiUrl: "/api-mainnet", sandboxApiUrl: "/api-sandbox" });

      expect(connectSrc).not.toContain("/api-mainnet");
      expect(connectSrc).not.toContain("/api-sandbox");
      expect(connectSrc).toContain("'self'");
    });

    it("allows the hosts google analytics sends hits to", () => {
      const { connectSrc } = setup({});

      expect(connectSrc).toContain("https://www.googletagmanager.com");
      expect(connectSrc).toContain("https://*.google-analytics.com");
      expect(connectSrc).toContain("https://*.google.com");
    });

    it("allows images served from the console cdn", () => {
      const { imgSrc } = setup({});

      expect(imgSrc).toContain("https://console-cdn.akash.network");
    });

    it("allows ibc asset logos served from the chain registry", () => {
      const { imgSrc } = setup({});

      expect(imgSrc).toContain("https://raw.githubusercontent.com");
    });

    it("adds Sentry CSP reporting directives to a page load that reports violations", () => {
      const { reportUri, reportTo } = setup({ sentryDsn: "https://publicKey@o877251.ingest.sentry.io/4504", reportViolations: true });

      expect(reportUri).toBe("report-uri https://o877251.ingest.sentry.io/api/4504/security/?sentry_key=publicKey");
      expect(reportTo).toBe("report-to csp-endpoint");
    });

    it("omits Sentry CSP reporting directives from a page load that does not report violations", () => {
      const { reportUri, reportTo } = setup({ sentryDsn: "https://publicKey@o877251.ingest.sentry.io/4504", reportViolations: false });

      expect(reportUri).toBeUndefined();
      expect(reportTo).toBeUndefined();
    });

    it("omits Sentry CSP reporting directives when no Sentry DSN is configured", () => {
      const { reportUri, reportTo } = setup({ reportViolations: true });

      expect(reportUri).toBeUndefined();
      expect(reportTo).toBeUndefined();
    });
  });

  describe(isSampledForViolationReports.name, () => {
    it("samples a page load whose draw falls below the sample rate", () => {
      expect(isSampledForViolationReports(() => VIOLATION_REPORT_SAMPLE_RATE / 2)).toBe(true);
    });

    it("does not sample a page load whose draw equals the sample rate", () => {
      expect(isSampledForViolationReports(() => VIOLATION_REPORT_SAMPLE_RATE)).toBe(false);
    });
  });

  describe("getContentSecurityPolicyHeaderName", () => {
    it("returns the enforce header when CSP_MODE is enforce", () => {
      vi.stubEnv("CSP_MODE", "enforce");
      expect(getContentSecurityPolicyHeaderName()).toBe("Content-Security-Policy");
    });

    it("returns the report-only header by default", () => {
      vi.stubEnv("CSP_MODE", "");
      expect(getContentSecurityPolicyHeaderName()).toBe("Content-Security-Policy-Report-Only");
    });
  });

  describe("getContentSecurityPolicyReportHeaders", () => {
    it("returns Report-To and Reporting-Endpoints headers for the Sentry CSP endpoint", () => {
      const headers = getContentSecurityPolicyReportHeaders({ sentryDsn: "https://publicKey@o877251.ingest.sentry.io/4504", reportViolations: true });

      expect(headers).toEqual([
        {
          name: "Report-To",
          value: JSON.stringify({
            group: "csp-endpoint",
            max_age: 10886400,
            endpoints: [{ url: "https://o877251.ingest.sentry.io/api/4504/security/?sentry_key=publicKey" }],
            include_subdomains: true
          })
        },
        {
          name: "Reporting-Endpoints",
          value: 'csp-endpoint="https://o877251.ingest.sentry.io/api/4504/security/?sentry_key=publicKey"'
        }
      ]);
    });

    it("returns no reporting headers for a page load that does not report violations", () => {
      expect(getContentSecurityPolicyReportHeaders({ sentryDsn: "https://publicKey@o877251.ingest.sentry.io/4504", reportViolations: false })).toEqual([]);
    });

    it("returns no reporting headers when no Sentry DSN is configured", () => {
      expect(getContentSecurityPolicyReportHeaders({ reportViolations: true })).toEqual([]);
    });
  });

  function setup(input: ContentSecurityPolicyInput) {
    const policy = buildContentSecurityPolicy("test-nonce", input);
    const directives = Object.fromEntries(policy.split("; ").map(directive => [directive.split(" ")[0], directive]));
    return {
      policy,
      connectSrc: directives["connect-src"],
      imgSrc: directives["img-src"],
      reportUri: directives["report-uri"],
      reportTo: directives["report-to"]
    };
  }
});
