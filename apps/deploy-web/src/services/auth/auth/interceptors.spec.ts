import { mock } from "@akashnetwork/dev-config/test/mock";
import type { AxiosHeaders, InternalAxiosRequestConfig } from "axios";
import { describe, expect, it } from "bun:test";

import { withUserToken } from "./interceptors";

describe("Auth Axios Interceptors", () => {
  describe("withUserToken", () => {
    it("should set baseURL to proxy", () => {
      const config = {
        baseURL: "/",
        headers: mock<AxiosHeaders>()
      } as unknown as InternalAxiosRequestConfig;
      withUserToken(config);

      expect(config.baseURL).toBe("/api/proxy");
    });
  });
});
