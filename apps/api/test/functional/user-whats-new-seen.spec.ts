import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { container } from "tsyringe";

import { UserAuthTokenService } from "@src/auth/services/user-auth-token/user-auth-token.service";
import { app } from "@src/rest-app";
import { UserRepository } from "@src/user/repositories/user/user.repository";

type CurrentUserBody = { data: { id: string; whatsNewSeenReleaseIds: string[] } };

describe("What's New seen releases", () => {
  const userRepository = container.resolve(UserRepository);
  const userAuthTokenService = container.resolve(UserAuthTokenService);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("POST /v1/user/markWhatsNewReleasesSeen", () => {
    it("returns 401 when the user is not authenticated", async () => {
      const response = await markSeen({ releaseIds: ["sidekick"] });

      expect(response.status).toBe(401);
    });

    it("shows the current user as having seen no release until one is marked", async () => {
      const { token } = await setup();

      const me = await getCurrentUser(token);

      expect(me.data.whatsNewSeenReleaseIds).toEqual([]);
    });

    it("records the release ids and exposes them on the current user", async () => {
      const { user, token } = await setup();

      const response = await markSeen({ releaseIds: ["sidekick", "templates"] }, token);
      const me = await getCurrentUser(token);

      expect(response.status).toBe(204);
      expect(me.data.id).toBe(user.id);
      expect(me.data.whatsNewSeenReleaseIds).toEqual(["sidekick", "templates"]);
    });

    it("adds to the release ids already seen on another browser", async () => {
      const { token } = await setup();

      await markSeen({ releaseIds: ["sidekick"] }, token);
      const response = await markSeen({ releaseIds: ["affiliates", "sidekick"] }, token);
      const me = await getCurrentUser(token);

      expect(response.status).toBe(204);
      expect(me.data.whatsNewSeenReleaseIds).toEqual(["affiliates", "sidekick"]);
    });

    it.each([
      { case: "no release ids", body: { releaseIds: [] } },
      { case: "more than 20 release ids", body: { releaseIds: Array.from({ length: 21 }, (_, index) => `release-${index}`) } },
      { case: "an id with uppercase letters", body: { releaseIds: ["Sidekick"] } },
      { case: "an id with a space", body: { releaseIds: ["side kick"] } },
      { case: "an empty id", body: { releaseIds: [""] } },
      { case: "an id longer than 64 characters", body: { releaseIds: ["a".repeat(65)] } },
      { case: "an id that is not a string", body: { releaseIds: [42] } },
      { case: "no releaseIds field", body: {} }
    ])("returns 400 and stores nothing for $case", async ({ body }) => {
      const { user, token } = await setup();

      const response = await markSeen(body, token);

      expect(response.status).toBe(400);
      expect((await userRepository.findById(user.id))?.whatsNewSeenReleaseIds).toEqual([]);
    });

    it("accepts an id of exactly 64 characters", async () => {
      const { token } = await setup();
      const longestReleaseId = "a".repeat(64);

      const response = await markSeen({ releaseIds: [longestReleaseId] }, token);

      expect(response.status).toBe(204);
    });
  });

  function markSeen(body: unknown, token?: string) {
    return app.request("/v1/user/markWhatsNewReleasesSeen", {
      method: "POST",
      headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body)
    });
  }

  async function getCurrentUser(token: string) {
    const response = await app.request("/v1/user/me", { headers: { authorization: `Bearer ${token}` } });
    return (await response.json()) as CurrentUserBody;
  }

  async function setup() {
    const user = await userRepository.create({ userId: faker.string.uuid(), username: `user-${faker.string.alphanumeric(12)}` });
    const token = faker.string.alphanumeric(40);

    vi.spyOn(userAuthTokenService, "getValidUserId").mockImplementation(async header => (header.replace(/^Bearer +/i, "") === token ? user.userId! : null));

    return { user, token };
  }
});
