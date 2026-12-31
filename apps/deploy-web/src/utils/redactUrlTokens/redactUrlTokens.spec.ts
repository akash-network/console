import { describe, expect, it } from "vitest";

import { redactUrlTokens } from "./redactUrlTokens";

describe(redactUrlTokens.name, () => {
  it.each([
    ["/invitations#token=Abc_def-123", "/invitations#token=[redacted]"],
    ["/user/confirm-delete?ref=mail#token=secret&step=2", "/user/confirm-delete?ref=mail#token=[redacted]&step=2"],
    ["https://console.akash.network/a?token=one&x=1", "https://console.akash.network/a?token=[redacted]&x=1"],
    ["/b#from=mail&TOKEN=two", "/b#from=mail&TOKEN=[redacted]"],
    ["token=three&x=1", "token=[redacted]&x=1"],
    ["/c;token=four", "/c;token=[redacted]"],
    ["/organization/cloudflare/callback?code=five&state=six.seven", "/organization/cloudflare/callback?code=[redacted]&state=[redacted]"]
  ])("redacts %s", (url, redacted) => {
    expect(redactUrlTokens(url)).toBe(redacted);
  });

  it.each(["/deployments", "/x?mytoken=keep", "/y#accesstoken=keep", "/z?zipcode=keep"])("leaves %s alone", url => {
    expect(redactUrlTokens(url)).toBe(url);
  });
});
