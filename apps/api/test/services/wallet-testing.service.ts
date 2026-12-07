import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import type { GetUsers200ResponseOneOfInner } from "auth0";
import { vi } from "bun:test";
import type { Hono } from "hono";
import { decode } from "jsonwebtoken";
import { container } from "tsyringe";

import { AbilityService } from "@src/auth/services/ability/ability.service";
import { AuthService } from "@src/auth/services/auth.service";
import { Auth0Service } from "@src/auth/services/auth0/auth0.service";
import { UserWalletRepository } from "@src/billing/repositories/user-wallet/user-wallet.repository";
import { WalletInitializerService } from "@src/billing/services";
import { DomainEventsService } from "@src/core/services/domain-events/domain-events.service";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { NotificationService } from "@src/notifications/services/notification/notification.service";
import { OrganizationContextResolver } from "@src/organization/services/organization-context/organization-context.resolver";
import { type UserOutput, UserRepository } from "@src/user/repositories";

export class WalletTestingService<T extends Hono<any>> {
  readonly #auth0Users = new Map<string, GetUsers200ResponseOneOfInner>();

  constructor(private readonly app: T) {}

  async createUserAndWallet() {
    const { user, token } = await this.createRegisteredUser();
    const wallet = await this.createWallet(user);

    return { user, token, wallet };
  }

  async finishTrial(wallet: { id: number }) {
    const userRepository = container.resolve(UserWalletRepository);
    await userRepository.updateById(wallet.id, { isTrialing: false });
  }

  private async createWallet(user: UserOutput) {
    vi.spyOn(container.resolve(DomainEventsService), "publish").mockResolvedValue(null);

    const organizationContext = await container.resolve(OrganizationContextResolver).resolve({ user });

    return container.resolve(ExecutionContextService).runWithContext(async () => {
      container.resolve(AuthService).currentUser = user;
      container.resolve(ExecutionContextService).set("ORGANIZATION_CONTEXT", organizationContext);
      container.resolve(AuthService).ability = container.resolve(AbilityService).getAbilityFor("REGULAR_USER", user);
      return await container.resolve(WalletInitializerService).initializeAndGrantTrialLimits(user.id);
    });
  }

  /**
   * Creates a registered user and returns the user and token.
   * Specify the user code to use for the user.
   * @returns The user and token.
   */
  async createRegisteredUser(
    claims: Partial<{
      username: string;
      email: string;
      email_verified: boolean;
      name: string;
      nickname: string;
      picture: string;
      updated_at: string;
      sub: string;
    }> = {}
  ) {
    const oauth2ServerUrl = "http://localhost:8080";
    const redirectUri = "http://localhost:8080/api";
    const requestParams = new URLSearchParams({
      client_id: "debug-client",
      scope: "openid profile email",
      response_type: "code",
      redirect_uri: redirectUri,
      audience: "my-audience",
      action: "signup",
      nonce: faker.string.alphanumeric(43)
    });
    const tokenResponse = await fetch(`${oauth2ServerUrl}/default/authorize?${requestParams}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      redirect: "manual",
      body: new URLSearchParams({
        username: claims.username ?? faker.internet.displayName(),
        claims: JSON.stringify({
          sub: claims.sub ?? faker.string.uuid(),
          email: claims.email ?? faker.internet.email().toLowerCase(),
          email_verified: claims.email_verified ?? true,
          name: claims.name ?? faker.person.fullName(),
          nickname: claims.nickname ?? faker.person.firstName(),
          picture: claims.picture ?? faker.image.url(),
          updated_at: claims.updated_at ?? faker.date.recent().toISOString()
        })
      })
    });

    const redirectLocation = new URL(tokenResponse.headers.get("Location") ?? "");
    const code = redirectLocation.searchParams.get("code") || "";

    const result = await fetch(`${oauth2ServerUrl}/default/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: "debug-client",
        client_secret: "debug-client-secret"
      }).toString()
    });
    const { access_token } = (await result.json()) as {
      token_type: string;
      access_token: string;
      refresh_token: string;
      id_token: string;
      expires_in: number;
    };

    const decoded = decode(access_token) as { sub: string; email: string; nickname: string; email_verified: boolean };

    this.#auth0Users.set(
      decoded.sub,
      mock<GetUsers200ResponseOneOfInner>({ user_id: decoded.sub, email: decoded.email, email_verified: decoded.email_verified })
    );
    vi.spyOn(container.resolve(Auth0Service), "getUser").mockImplementation(async userId => this.#auth0Users.get(userId) ?? null);
    vi.spyOn(container.resolve(NotificationService), "createDefaultChannel").mockResolvedValue(undefined);
    const userResponse = await this.app.request(`/v1/register-user`, {
      method: "POST",
      headers: new Headers({
        "Content-Type": "application/json",
        Authorization: `Bearer ${access_token}`
      }),
      body: JSON.stringify({
        wantedUsername: decoded.nickname,
        subscribedToNewsletter: false
      })
    });
    const body = (await userResponse.json()) as { data: any };

    if (!body.data.id) {
      throw new Error("User registration failed");
    }

    await this.acceptFairUsePolicy(body.data.id);

    return { user: body.data, token: access_token };
  }

  /** Registration leaves the policy unaccepted, and a trial create without it is refused, so every test user accepts up front. */
  async acceptFairUsePolicy(userId: string) {
    await container.resolve(UserRepository).updateById(userId, { fairUsePolicyAcceptedAt: new Date() });
  }

  async getWalletByUserId(userId: string, token: string): Promise<{ id: number; address: string; creditAmount: number }> {
    const walletResponse = await this.app.request(`/v1/wallets?userId=${userId}`, {
      headers: new Headers({ "Content-Type": "application/json", authorization: `Bearer ${token}` })
    });
    const { data } = (await walletResponse.json()) as any;

    return data[0];
  }
}
