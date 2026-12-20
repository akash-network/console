import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { SearchResult } from "@src/http-schemas/search.schema";
import { SearchService } from "@src/services/search/search.service";

describe("searchRouter", () => {
  it("returns what the trimmed query names", async () => {
    const { app, searchService } = setup();
    const results: SearchResult[] = [
      { type: "block", height: 7 },
      { type: "proposal", id: 7, title: null }
    ];
    searchService.search.mockResolvedValue(results);

    const response = await app.request("/v1/search?q=%207%20");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: results });
    expect(searchService.search).toHaveBeenCalledWith("7");
  });

  it("rejects a missing, blank or overlong query", async () => {
    const { app, searchService } = setup();
    searchService.search.mockResolvedValue([]);

    expect((await app.request("/v1/search")).status).toBe(400);
    expect((await app.request("/v1/search?q=%20%20")).status).toBe(400);
    expect((await app.request(`/v1/search?q=${"a".repeat(129)}`)).status).toBe(400);
    expect(searchService.search).not.toHaveBeenCalled();
    expect((await app.request(`/v1/search?q=${"a".repeat(128)}`)).status).toBe(200);
  });

  function setup() {
    const searchService = mock<SearchService>();
    container.registerInstance(SearchService, searchService);
    return { app: createApp("api"), searchService };
  }
});
