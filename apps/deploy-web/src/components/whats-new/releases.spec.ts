import { describe, expect, it } from "bun:test";

import { ORGANIZATIONS_RELEASE_ID } from "./organizationsRelease";
import { markSeenThrough, newestReleaseOf, nextReleaseToAnnounce, releasesNewlySeenThrough, WHATS_NEW_RELEASE_IDS } from "./releases";

const NEWEST_FIRST = ["newest", "middle", "oldest"];

describe("releases", () => {
  it("lists the Organizations release", () => {
    expect(WHATS_NEW_RELEASE_IDS).toContain(ORGANIZATIONS_RELEASE_ID);
  });

  describe(newestReleaseOf.name, () => {
    it("picks the newest of the candidates, whatever order they come in", () => {
      expect(newestReleaseOf(["oldest", "middle"], NEWEST_FIRST)).toBe("middle");
    });

    it("returns null when there is no candidate", () => {
      expect(newestReleaseOf([], NEWEST_FIRST)).toBeNull();
    });

    it("ignores a candidate that is not a release", () => {
      expect(newestReleaseOf(["retired"], NEWEST_FIRST)).toBeNull();
    });

    it("orders by the release list by default", () => {
      expect(newestReleaseOf([ORGANIZATIONS_RELEASE_ID])).toBe(ORGANIZATIONS_RELEASE_ID);
    });
  });

  describe(nextReleaseToAnnounce.name, () => {
    it("announces the newest release this account has not seen", () => {
      expect(nextReleaseToAnnounce(["oldest", "newest"], [], NEWEST_FIRST)).toBe("newest");
    });

    it("skips a release that was already seen", () => {
      expect(nextReleaseToAnnounce(["middle", "oldest"], ["middle"], NEWEST_FIRST)).toBe("oldest");
    });

    it("announces nothing once every release is seen", () => {
      expect(nextReleaseToAnnounce(["middle"], ["middle"], NEWEST_FIRST)).toBeNull();
    });

    it("orders by the release list by default", () => {
      expect(nextReleaseToAnnounce([ORGANIZATIONS_RELEASE_ID], [])).toBe(ORGANIZATIONS_RELEASE_ID);
    });
  });

  describe(markSeenThrough.name, () => {
    it("marks the release and every older one as seen, keeping what was seen before", () => {
      expect(markSeenThrough("middle", ["unrelated"], NEWEST_FIRST)).toEqual(["unrelated", "middle", "oldest"]);
    });

    it("leaves newer releases unseen", () => {
      expect(markSeenThrough("oldest", [], NEWEST_FIRST)).toEqual(["oldest"]);
    });

    it("does not record a release twice", () => {
      expect(markSeenThrough("newest", ["middle"], NEWEST_FIRST)).toEqual(["middle", "newest", "oldest"]);
    });

    it("returns the same list when nothing new was seen, so the stored list is not rewritten", () => {
      const seen = ["middle", "oldest"];

      expect(markSeenThrough("middle", seen, NEWEST_FIRST)).toBe(seen);
    });

    it("orders by the release list by default", () => {
      expect(markSeenThrough(ORGANIZATIONS_RELEASE_ID, [])).toEqual([ORGANIZATIONS_RELEASE_ID]);
    });
  });

  describe(releasesNewlySeenThrough.name, () => {
    it("names the release and every older one not seen yet", () => {
      expect(releasesNewlySeenThrough("middle", ["unrelated"], NEWEST_FIRST)).toEqual(["middle", "oldest"]);
    });

    it("leaves out releases already seen", () => {
      expect(releasesNewlySeenThrough("newest", ["middle"], NEWEST_FIRST)).toEqual(["newest", "oldest"]);
    });

    it("names nothing when the release and every older one were seen", () => {
      expect(releasesNewlySeenThrough("middle", ["middle", "oldest"], NEWEST_FIRST)).toEqual([]);
    });

    it("orders by the release list by default", () => {
      expect(releasesNewlySeenThrough(ORGANIZATIONS_RELEASE_ID, [])).toEqual([ORGANIZATIONS_RELEASE_ID]);
    });
  });
});
