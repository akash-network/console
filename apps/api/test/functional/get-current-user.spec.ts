import { faker } from "@faker-js/faker";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UserAuthTokenService } from "@src/auth/services/user-auth-token/user-auth-token.service";
import { app } from "@src/rest-app";
import { UserRepository } from "@src/user/repositories/user/user.repository";

describe("GET /v1/user/me", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns when the account was created", async () => {
    const { user, headers } = await setup();

    const response = await app.request("/v1/user/me", { headers });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { id: user.id, createdAt: user.createdAt!.toISOString() } });
  });

  it("tells an account its free trial is unavailable, without saying since when or why", async () => {
    const { headers } = await setup({ trialUnavailableAt: new Date() });

    const response = await app.request("/v1/user/me", { headers });
    const { data } = (await response.json()) as { data: Record<string, unknown> };

    expect(response.status).toBe(200);
    expect(data.isTrialUnavailable).toBe(true);
    expect(data).not.toHaveProperty("trialUnavailableAt");
  });

  it("leaves out the browser id kept for abuse checks", async () => {
    const { user, headers } = await setup({ lastBrowserId: faker.string.uuid() });

    const response = await app.request("/v1/user/me", { headers });
    const { data } = (await response.json()) as { data: Record<string, unknown> };

    expect(data.id).toBe(user.id);
    expect(data).not.toHaveProperty("lastBrowserId");
  });

  it("tells every other account its free trial is not unavailable", async () => {
    const { headers } = await setup();

    const response = await app.request("/v1/user/me", { headers });

    expect(await response.json()).toMatchObject({ data: { isTrialUnavailable: false } });
  });

  async function setup(input?: { trialUnavailableAt?: Date; lastBrowserId?: string }) {
    const user = await container.resolve(UserRepository).create({
      trialUnavailableAt: input?.trialUnavailableAt,
      lastBrowserId: input?.lastBrowserId,
      userId: faker.string.uuid(),
      username: `user-${faker.string.alphanumeric(12)}`,
      email: faker.internet.email().toLowerCase(),
      emailVerified: true
    });
    const token = faker.string.alphanumeric(40);
    vi.spyOn(container.resolve(UserAuthTokenService), "getValidUserId").mockImplementation(async header =>
      header.replace(/^Bearer +/i, "") === token ? user.userId : null
    );

    return { user, headers: { authorization: `Bearer ${token}` } };
  }
});
