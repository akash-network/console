import { afterEach, describe, expect, it } from "vitest";

import { carriesCloudflareReturn, forgetCloudflareReturn, keepCloudflareReturnOutOfAddress, readCloudflareReturn } from "./cloudflareReturn";

const CALLBACK = "/organization/cloudflare/callback";

describe("cloudflareReturn", () => {
  afterEach(() => {
    forgetCloudflareReturn();
    window.history.replaceState(null, "", "/");
  });

  it("takes what Cloudflare sent out of the address the page opened with", () => {
    setup({ url: `${CALLBACK}?code=one&state=org.sealed`, historyState: { idx: 3 } });

    keepCloudflareReturnOutOfAddress();

    expect(window.location.href).toBe(`http://localhost:3000${CALLBACK}`);
    expect(window.history.state).toEqual({ idx: 3 });
    expect(readCloudflareReturn()).toEqual({ code: "one", state: "org.sealed", isDeclined: false });
  });

  it.each([
    { url: `${CALLBACK}?code=one&state=two`, expected: true },
    { url: `/login?returnTo=${encodeURIComponent(`${CALLBACK}?code=one`)}`, expected: true },
    { url: `/login?returnTo=${encodeURIComponent(encodeURIComponent(`${CALLBACK}?state=two`))}`, expected: true },
    { url: CALLBACK, expected: false },
    { url: "/apps/github/callback?code=one&state=two", expected: false },
    { url: "/?code=SPRING", expected: false }
  ])("says $expected when asked whether $url carries what Cloudflare sent", ({ url, expected }) => {
    expect(carriesCloudflareReturn(url)).toBe(expected);
  });

  it("reads it from the address when the running app opened the page", () => {
    setup({ url: `${CALLBACK}?code=one&state=org.sealed` });

    expect(readCloudflareReturn()).toEqual({ code: "one", state: "org.sealed", isDeclined: false });
    expect(window.location.search).toBe("");
  });

  it.each([
    { error: "access_denied", isDeclined: true },
    { error: "server_error", isDeclined: false }
  ])("tells a declined authorization from another failure: $error", ({ error, isDeclined }) => {
    setup({ url: `${CALLBACK}?error=${error}&state=org.sealed` });

    expect(readCloudflareReturn()).toEqual({ code: null, state: "org.sealed", isDeclined });
  });

  it("answers until it is forgotten", () => {
    setup({ url: `${CALLBACK}?code=one&state=org.sealed` });

    readCloudflareReturn();
    expect(readCloudflareReturn()).toMatchObject({ code: "one" });

    forgetCloudflareReturn();
    expect(readCloudflareReturn()).toBeUndefined();
  });

  it.each(["/apps/github/callback?code=one&state=two", "/deployments?tab=LOGS", CALLBACK])("leaves %s alone", url => {
    setup({ url });

    expect(readCloudflareReturn()).toBeUndefined();
    expect(`${window.location.pathname}${window.location.search}`).toBe(url);
  });

  function setup(input: { url: string; historyState?: unknown }) {
    window.history.replaceState(input.historyState ?? null, "", input.url);
  }
});
