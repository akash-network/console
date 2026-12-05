import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import { UrlService } from "@src/utils/urlUtils";
import type { AppTypedContext } from "../defineServerSideProps/defineServerSideProps";
import { resolveHomePath } from "./resolveHomePath";

describe(resolveHomePath.name, () => {
  it("lands a signed-in user on Projects", async () => {
    const { context } = setup({ isSignedIn: true });

    expect(await resolveHomePath(context)).toBe("/projects");
  });

  it("sends a signed-out visitor to the Deployments list", async () => {
    const { context } = setup({ isSignedIn: false });

    expect(await resolveHomePath(context)).toBe("/deployments");
  });

  function setup(input: { isSignedIn: boolean }) {
    const session = { user: { id: "user-1" }, accessTokenExpiresAt: Date.now() / 1000 + 3600 };
    const context = mock<AppTypedContext>({
      getCurrentSession: vi.fn(async () => (input.isSignedIn ? session : null)) as AppTypedContext["getCurrentSession"],
      services: mock<AppTypedContext["services"]>({ urlService: UrlService })
    });

    return { context };
  }
});
