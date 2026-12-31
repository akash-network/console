import { describe, expect, it } from "vitest";

import { hasUrlTokens, redactUrlTokens } from "./redactUrlTokens";

describe(redactUrlTokens.name, () => {
  it.each([
    ["/invitations#token=Abc_def-123", "/invitations#token=[redacted]"],
    ["/user/confirm-delete?ref=mail#token=secret&step=2", "/user/confirm-delete?ref=mail#token=[redacted]&step=2"],
    ["https://console.akash.network/a?token=one&x=1", "https://console.akash.network/a?token=[redacted]&x=1"],
    ["/b#from=mail&TOKEN=two", "/b#from=mail&TOKEN=[redacted]"],
    ["token=three&x=1", "token=[redacted]&x=1"],
    ["/c;token=four", "/c;token=[redacted]"],
    ["/organization/cloudflare/callback?code=five&state=six.seven", "/organization/cloudflare/callback?code=[redacted]&state=[redacted]"],
    [
      `/login?tab=login&returnTo=${encodeURIComponent("/organization/cloudflare/callback?code=fi%2Bve&state=six.seven")}&ref=mail`,
      "/login?tab=login&returnTo=%2Forganization%2Fcloudflare%2Fcallback%3Fcode%3D[redacted]%26state%3D[redacted]&ref=mail"
    ],
    [
      `/login?returnTo=${encodeURIComponent(`/login?returnTo=${encodeURIComponent("/callback?state=six&x=1&code=five")}`)}`,
      "/login?returnTo=%2Flogin%3FreturnTo%3D%252Fcallback%253Fstate%253D[redacted]%2526x%253D1%2526code%253D[redacted]"
    ],
    ["/login?returnTo=%2finvitations%23token%3dabc%26x%3d1", "/login?returnTo=%2finvitations%23token%3d[redacted]%26x%3d1"],
    ["/login?returnTo=/a?code%3Dfive%26x%3D1", "/login?returnTo=/a?code%3D[redacted]%26x%3D1"],
    ["/login?returnTo=%2Fa%3Fcode%3Dfive%zz", "/login?returnTo=%2Fa%3Fcode%3D[redacted]"]
  ])("redacts %s", (url, redacted) => {
    expect(redactUrlTokens(url)).toBe(redacted);
    expect(hasUrlTokens(url)).toBe(true);
  });

  it.each(["/deployments", "/x?mytoken=keep", "/y#accesstoken=keep", "/z?zipcode=keep", "/login?returnTo=%2Fz%3Fzipcode%3Dkeep"])("leaves %s alone", url => {
    expect(redactUrlTokens(url)).toBe(url);
    expect(hasUrlTokens(url)).toBe(false);
  });
});
