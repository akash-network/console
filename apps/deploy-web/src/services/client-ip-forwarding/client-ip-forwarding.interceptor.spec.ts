import { AxiosHeaders, type InternalAxiosRequestConfig } from "axios";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { requestExecutionContext } from "@src/lib/nextjs/requestExecutionContext";
import { clientIpForwardingInterceptor } from "./client-ip-forwarding.interceptor";

describe(clientIpForwardingInterceptor.name, () => {
  it("forwards the visitor's ip, Cloudflare location, forwarding chain and user agent", () => {
    const config = setup({
      incoming: {
        "cf-connecting-ip": "203.0.113.7",
        "cf-ipcountry": "UA",
        "cf-region-code": "43",
        "x-forwarded-for": "203.0.113.7, 10.0.0.1",
        "user-agent": "Mozilla/5.0",
        cookie: "session=secret"
      }
    });

    expect(config.headers.toJSON()).toEqual({
      "cf-connecting-ip": "203.0.113.7",
      "cf-ipcountry": "UA",
      "cf-region-code": "43",
      "x-forwarded-for": "203.0.113.7, 10.0.0.1",
      "user-agent": "Mozilla/5.0"
    });
  });

  it("forwards only the headers the visitor's request carried", () => {
    const config = setup({ incoming: { "cf-ipcountry": "IR" } });

    expect(config.headers.toJSON()).toEqual({ "cf-ipcountry": "IR" });
  });

  it("leaves the request as it is outside a request context", () => {
    const config = clientIpForwardingInterceptor(mock<InternalAxiosRequestConfig>({ headers: new AxiosHeaders() }));

    expect(config.headers.toJSON()).toEqual({});
  });

  function setup(input: { incoming: Record<string, string> }) {
    return requestExecutionContext.run({ headers: new Headers(input.incoming) }, () =>
      clientIpForwardingInterceptor(mock<InternalAxiosRequestConfig>({ headers: new AxiosHeaders() }))
    );
  }
});
