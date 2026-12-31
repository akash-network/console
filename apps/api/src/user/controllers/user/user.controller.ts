import { Context } from "hono";
import assert from "http-assert";
import { singleton } from "tsyringe";

import { AuthService, Protected } from "@src/auth/services/auth.service";
import { UserAuthTokenService } from "@src/auth/services/user-auth-token/user-auth-token.service";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { RegisterUserInput, RegisterUserResponse } from "@src/user/routes/register-user/register-user.router";
import type { CurrentUserSchema } from "@src/user/schemas/user.schema";
import { AccountStatusService } from "@src/user/services/account-status/account-status.service";
import { UserService } from "@src/user/services/user/user.service";

@singleton()
export class UserController {
  constructor(
    private readonly authService: AuthService,
    private readonly executionContextService: ExecutionContextService,
    private readonly userService: UserService,
    private readonly userAuthTokenService: UserAuthTokenService,
    private readonly accountStatusService: AccountStatusService
  ) {}

  get httpContext(): Context {
    return this.executionContextService.get("HTTP_CONTEXT")!;
  }

  async registerUser(data: RegisterUserInput): Promise<RegisterUserResponse> {
    const { req, var: httpVars } = this.httpContext;
    const userId = await this.userAuthTokenService.getValidUserId(req.header("authorization") || "");
    assert(userId, 401, "Invalid or expired token");
    const { isNewUser, ...user } = await this.userService.registerUser({
      userId,
      wantedUsername: data.wantedUsername,
      subscribedToNewsletter: !!data.subscribedToNewsletter,
      timezone: data.timezone,
      ip: httpVars.clientInfo?.ip,
      userAgent: httpVars.clientInfo?.userAgent,
      fingerprint: httpVars.clientInfo?.fingerprint,
      browserId: httpVars.clientInfo?.browserId,
      location: httpVars.clientInfo?.location,
      referralCode: data.referralCode
    });
    return { data: user, isNewUser };
  }

  @Protected([{ action: "read", subject: "User" }])
  async getCurrentUser(): Promise<{ data: CurrentUserSchema }> {
    assert(this.authService.currentUser, 401);
    const { lastUsedOrganizationId, trialUnavailableAt, lastBrowserId, ...user } = this.authService.currentUser;
    const accountStatusReason = await this.accountStatusService.findUserReasonOf(user);

    return { data: { ...user, accountStatusReason, isTrialUnavailable: !!trialUnavailableAt } as CurrentUserSchema };
  }

  async getUserByUsername(username: string) {
    const user = await this.userService.getUserByUsername(username);
    assert(user, 404, "User not found");
    return user;
  }

  async updateSettings(data: {
    username: string;
    subscribedToNewsletter?: boolean;
    bio?: string | null;
    youtubeUsername?: string | null;
    twitterUsername?: string | null;
    githubUsername?: string | null;
    subscribedToProductUpdates?: boolean;
    timezone?: string;
  }): Promise<void> {
    assert(this.authService.currentUser?.id, 401);

    const userId = this.authService.currentUser.id;
    await this.userService.updateUserDetails(userId, data);
  }

  async checkUsernameAvailable(username: string) {
    const existingUser = await this.userService.getUserByUsername(username);
    const isAvailable = !existingUser;
    return { isAvailable };
  }

  async subscribeToNewsletter() {
    assert(this.authService.currentUser?.id, 401);
    const userId = this.authService.currentUser.id;
    await this.userService.subscribeToNewsletter(userId);
  }

  async skipOnboarding() {
    assert(this.authService.currentUser?.id, 401);
    const userId = this.authService.currentUser.id;
    await this.userService.skipOnboarding(userId);
  }

  async acceptFairUsePolicy() {
    assert(this.authService.currentUser?.id, 401);
    const userId = this.authService.currentUser.id;
    await this.userService.acceptFairUsePolicy(userId);
  }

  async markGetStartedDismissed() {
    assert(this.authService.currentUser?.id, 401);
    const userId = this.authService.currentUser.id;
    await this.userService.markGetStartedDismissed(userId);
  }

  async markAgentSetupCopied() {
    assert(this.authService.currentUser?.id, 401);
    const userId = this.authService.currentUser.id;
    await this.userService.markAgentSetupCopied(userId);
  }

  async markGithubStarPrompted() {
    assert(this.authService.currentUser?.id, 401);
    const userId = this.authService.currentUser.id;
    await this.userService.markGithubStarPrompted(userId);
  }

  async markWhatsNewReleasesSeen(releaseIds: string[]) {
    assert(this.authService.currentUser?.id, 401);
    const userId = this.authService.currentUser.id;
    await this.userService.markWhatsNewReleasesSeen(userId, releaseIds);
  }
}
