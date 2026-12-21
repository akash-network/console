import { describe, expect, it } from "bun:test";

import { WHATS_NEW_RELEASE_IDS as APP_RELEASE_IDS } from "@src/components/whats-new/releases";
import { WHATS_NEW_RELEASE_IDS } from "./whats-new-releases";

describe("WHATS_NEW_RELEASE_IDS", () => {
  it("marks every release the app can announce as seen", () => {
    expect(WHATS_NEW_RELEASE_IDS).toEqual(expect.arrayContaining([...APP_RELEASE_IDS]));
  });
});
