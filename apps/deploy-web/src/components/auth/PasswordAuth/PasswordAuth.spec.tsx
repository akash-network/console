import { type RefObject, useState } from "react";
import { mock } from "@akashnetwork/dev-config/test/mock";
import type { Tabs } from "@akashnetwork/ui/components";
import { describe, expect, it, vi } from "bun:test";
import type { ReadonlyURLSearchParams } from "next/navigation";
import type { NextRouter } from "next/router";

import { CaptchaChallengeError } from "@src/components/turnstile/CaptchaChallengeError";
import type { TurnstileRef } from "@src/components/turnstile/Turnstile";
import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import type { AuthService } from "@src/services/auth/auth/auth.service";
import type { SignInForm, SignInFormValues } from "../SignInForm/SignInForm";
import type { SignUpForm, SignUpFormValues } from "../SignUpForm/SignUpForm";
import type { SignUpTrialOffer } from "../SignUpTrialOffer/SignUpTrialOffer";
import { DEPENDENCIES, PasswordAuth } from "./PasswordAuth";

import { act, render, screen } from "@testing-library/react";
import { ComponentMock, MockComponents } from "@tests/unit/mocks";
import { TestContainerProvider } from "@tests/unit/TestContainerProvider";

describe(PasswordAuth.name, () => {
  it("sets active tab based on query param", () => {
    const TabsMock = vi.fn(ComponentMock as typeof Tabs);
    setup({
      searchParams: { tab: "signup" },
      dependencies: { Tabs: TabsMock as unknown as typeof Tabs }
    });
    expect(TabsMock).toHaveBeenCalledWith(expect.objectContaining({ value: "signup" }), expect.anything());
  });

  it("resets mutation error and updates tab query when switching tabs", async () => {
    const TabsMock = vi.fn(ComponentMock as typeof Tabs);
    const SignUpFormMock = vi.fn(ComponentMock as typeof SignUpForm);
    const RemoteApiErrorMock = vi.fn(({ error }) => error && <div>Unexpected error</div>);
    const { authService } = setup({
      searchParams: { tab: "signup" },
      dependencies: {
        Tabs: TabsMock as unknown as typeof Tabs,
        SignUpForm: SignUpFormMock,
        RemoteApiError: RemoteApiErrorMock
      }
    });
    authService.signup.mockRejectedValue(new Error("Account exists"));

    act(() =>
      SignUpFormMock.mock.lastCall![0].onSubmit({
        email: "test@example.com",
        password: "password123",
        termsAndConditions: true
      })
    );

    await vi.waitFor(() => {
      expect(screen.getByText(/unexpected error/i)).toBeInTheDocument();
    });

    act(() => TabsMock.mock.lastCall![0].onValueChange?.("login"));

    await vi.waitFor(() => {
      expect(screen.queryByText(/unexpected error/i)).not.toBeInTheDocument();
    });
  });

  it("does not authenticate with a captcha challenge that resolves after the user switched tabs", async () => {
    const TabsMock = vi.fn(ComponentMock as typeof Tabs);
    const SignInFormMock = vi.fn(ComponentMock as typeof SignInForm);
    const { authService, renderAndWaitResponse, abandonPendingChallenge } = setup({
      dependencies: { Tabs: TabsMock as unknown as typeof Tabs, SignInForm: SignInFormMock }
    });
    let solvePendingCaptcha: (response: { token: string }) => void = () => {};
    let rejectPendingCaptcha: (reason: unknown) => void = () => {};
    renderAndWaitResponse.mockReturnValue(
      new Promise((resolve, reject) => {
        solvePendingCaptcha = resolve;
        rejectPendingCaptcha = reject;
      })
    );
    abandonPendingChallenge.mockImplementation(() => rejectPendingCaptcha({ reason: "dismissed" }));

    await act(async () => SignInFormMock.mock.lastCall![0].onSubmit({ email: "test@example.com", password: "password123" }));
    await vi.waitFor(() => {
      expect(renderAndWaitResponse).toHaveBeenCalled();
    });

    await act(async () => TabsMock.mock.lastCall![0].onValueChange?.("signup"));
    await act(async () => solvePendingCaptcha({ token: "test-captcha-token" }));

    expect(authService.login).not.toHaveBeenCalled();
  });

  it("does not track password_auth_submit when the captcha is never solved", async () => {
    const SignInFormMock = vi.fn(ComponentMock as typeof SignInForm);
    const { authService, analyticsService, renderAndWaitResponse } = setup({
      dependencies: { SignInForm: SignInFormMock }
    });
    renderAndWaitResponse.mockRejectedValue(new CaptchaChallengeError("abandoned"));

    await act(async () => SignInFormMock.mock.lastCall![0].onSubmit({ email: "test@example.com", password: "password123" }));

    await vi.waitFor(() => {
      expect(renderAndWaitResponse).toHaveBeenCalled();
    });
    expect(analyticsService.track).not.toHaveBeenCalled();
    expect(authService.login).not.toHaveBeenCalled();
  });

  describe("when SignIn tab is open", () => {
    it("runs sign-in flow with captcha token, refreshes the session, and navigates back", async () => {
      const SignInFormMock = vi.fn(ComponentMock as typeof SignInForm);
      const { authService, analyticsService, checkSession, navigateBack } = setup({
        dependencies: { SignInForm: SignInFormMock }
      });
      const credentials: SignInFormValues = { email: "test@example.com", password: "password123" };

      act(() => SignInFormMock.mock.lastCall![0].onSubmit(credentials));

      await vi.waitFor(() => {
        expect(authService.login).toHaveBeenCalledWith({ ...credentials, captchaToken: "test-captcha-token" });
      });
      expect(analyticsService.track).toHaveBeenCalledWith("password_auth_submit", { type: "signin" });
      expect(authService.signup).not.toHaveBeenCalled();
      await vi.waitFor(() => {
        expect(checkSession).toHaveBeenCalled();
      });
      await vi.waitFor(() => {
        expect(navigateBack).toHaveBeenCalled();
      });
    });

    it("renders RemoteApiError when sign-in fails", async () => {
      const SignInFormMock = vi.fn(ComponentMock as typeof SignInForm);
      const RemoteApiErrorMock = vi.fn(({ error }) => error && <div>Unexpected error</div>);
      const { authService } = setup({
        dependencies: { SignInForm: SignInFormMock, RemoteApiError: RemoteApiErrorMock }
      });
      authService.login.mockRejectedValue(new Error("Invalid credentials"));

      act(() => SignInFormMock.mock.lastCall![0].onSubmit({ email: "test@example.com", password: "password123" }));

      await vi.waitFor(() => {
        expect(screen.getByText(/unexpected error/i)).toBeInTheDocument();
      });
    });
  });

  describe("when SignUp tab is open", () => {
    it("runs sign-up flow with captcha token, refreshes the session, and navigates back", async () => {
      const SignUpFormMock = vi.fn(ComponentMock as typeof SignUpForm);
      const { authService, analyticsService, checkSession, navigateBack } = setup({
        searchParams: { tab: "signup" },
        dependencies: { SignUpForm: SignUpFormMock }
      });
      const credentials: SignUpFormValues = {
        email: "test@example.com",
        password: "password123",
        termsAndConditions: true
      };

      act(() => SignUpFormMock.mock.lastCall![0].onSubmit(credentials));

      await vi.waitFor(() => {
        expect(authService.signup).toHaveBeenCalledWith({ ...credentials, captchaToken: "test-captcha-token" });
      });
      expect(analyticsService.track).toHaveBeenCalledWith("password_auth_submit", { type: "signup" });
      expect(authService.login).not.toHaveBeenCalled();
      await vi.waitFor(() => {
        expect(checkSession).toHaveBeenCalled();
      });
      await vi.waitFor(() => {
        expect(navigateBack).toHaveBeenCalled();
      });
    });

    it("ignores a second submit while the first is still in flight", async () => {
      const SignUpFormMock = vi.fn(ComponentMock as typeof SignUpForm);
      const { authService } = setup({
        searchParams: { tab: "signup" },
        dependencies: { SignUpForm: SignUpFormMock }
      });
      authService.signup.mockReturnValue(new Promise(() => {}));
      const credentials: SignUpFormValues = {
        email: "test@example.com",
        password: "password123",
        termsAndConditions: true
      };

      act(() => {
        SignUpFormMock.mock.lastCall![0].onSubmit(credentials);
        SignUpFormMock.mock.lastCall![0].onSubmit(credentials);
      });

      await vi.waitFor(() => {
        expect(authService.signup).toHaveBeenCalled();
      });
      expect(authService.signup).toHaveBeenCalledTimes(1);
    });

    it("submits again without surfacing an error after the captcha was dismissed mid-flight", async () => {
      const SignUpFormMock = vi.fn(ComponentMock as typeof SignUpForm);
      const RemoteApiErrorMock = vi.fn(({ error }) => error && <div>Unexpected error</div>);
      const { authService, renderAndWaitResponse, dismissCaptcha } = setup({
        searchParams: { tab: "signup" },
        dependencies: { SignUpForm: SignUpFormMock, RemoteApiError: RemoteApiErrorMock }
      });
      let rejectDismissedCaptcha: (reason: unknown) => void = () => {};
      renderAndWaitResponse.mockReturnValue(
        new Promise((_, reject) => {
          rejectDismissedCaptcha = reject;
        })
      );
      const credentials: SignUpFormValues = {
        email: "test@example.com",
        password: "password123",
        termsAndConditions: true
      };

      await act(async () => SignUpFormMock.mock.lastCall![0].onSubmit(credentials));
      await vi.waitFor(() => {
        expect(renderAndWaitResponse).toHaveBeenCalled();
      });
      await act(async () => {
        dismissCaptcha();
        rejectDismissedCaptcha({ reason: "dismissed" });
      });

      expect(screen.queryByText(/unexpected error/i)).not.toBeInTheDocument();

      renderAndWaitResponse.mockResolvedValue({ token: "test-captcha-token" });
      await act(async () => SignUpFormMock.mock.lastCall![0].onSubmit(credentials));

      await vi.waitFor(() => {
        expect(authService.signup).toHaveBeenCalledWith({ ...credentials, captchaToken: "test-captcha-token" });
      });
    });

    it("submits again after a failed attempt", async () => {
      const SignUpFormMock = vi.fn(ComponentMock as typeof SignUpForm);
      const { authService } = setup({
        searchParams: { tab: "signup" },
        dependencies: { SignUpForm: SignUpFormMock }
      });
      authService.signup.mockRejectedValueOnce(new Error("Email already in use"));
      const credentials: SignUpFormValues = {
        email: "test@example.com",
        password: "password123",
        termsAndConditions: true
      };

      await act(async () => SignUpFormMock.mock.lastCall![0].onSubmit(credentials));
      await vi.waitFor(() => {
        expect(authService.signup).toHaveBeenCalledTimes(1);
      });

      await act(async () => SignUpFormMock.mock.lastCall![0].onSubmit(credentials));

      await vi.waitFor(() => {
        expect(authService.signup).toHaveBeenCalledTimes(2);
      });
    });

    it("renders RemoteApiError when sign-up fails", async () => {
      const SignUpFormMock = vi.fn(ComponentMock as typeof SignUpForm);
      const RemoteApiErrorMock = vi.fn(({ error }) => error && <div>Unexpected error</div>);
      const { authService } = setup({
        searchParams: { tab: "signup" },
        dependencies: { SignUpForm: SignUpFormMock, RemoteApiError: RemoteApiErrorMock }
      });
      authService.signup.mockRejectedValue(new Error("Email already in use"));

      act(() =>
        SignUpFormMock.mock.lastCall![0].onSubmit({
          email: "test@example.com",
          password: "password123",
          termsAndConditions: true
        })
      );

      await vi.waitFor(() => {
        expect(screen.getByText(/unexpected error/i)).toBeInTheDocument();
      });
    });
  });

  describe("when ForgotPassword view is open", () => {
    it("swaps to the forgot-password form when SignInForm's forgot link is clicked", async () => {
      const SignInFormMock = vi.fn((() => <span>SignInForm</span>) as typeof SignInForm);
      const ForgotPasswordFormMock = vi.fn(() => <span>ForgotPasswordForm</span>);
      const { router } = setup({
        dependencies: {
          SignInForm: SignInFormMock,
          ForgotPasswordForm: ForgotPasswordFormMock as never
        }
      });

      await act(() => SignInFormMock.mock.lastCall![0].onForgotPasswordClick?.());

      await vi.waitFor(() => {
        expect(router.replace).toHaveBeenCalledTimes(1);
        expect(screen.getByText("ForgotPasswordForm")).toBeInTheDocument();
      });
    });

    it("submits the forgot-password form with the captcha token", async () => {
      const ForgotPasswordFormMock = vi.fn(ComponentMock as typeof DEPENDENCIES.ForgotPasswordForm);
      const { authService } = setup({
        searchParams: { tab: "forgot-password" },
        dependencies: { ForgotPasswordForm: ForgotPasswordFormMock }
      });

      await act(() => ForgotPasswordFormMock.mock.lastCall![0].onSubmit({ email: "test@example.com" }));

      await vi.waitFor(() => {
        expect(authService.sendPasswordResetEmail).toHaveBeenCalledWith({
          email: "test@example.com",
          captchaToken: "test-captcha-token"
        });
      });
    });
  });

  describe("trial credit subtext", () => {
    it("renders the standard trial credits without a referral welcome when the login/signup view is active", () => {
      setup();

      expect(screen.getByText("$1 credit to deploy your first container. No card required.")).toBeInTheDocument();
      expect(screen.queryByText("You were referred to Akash Console")).not.toBeInTheDocument();
    });

    it("does not render in the forgot-password view", () => {
      setup({ searchParams: { tab: "forgot-password" }, trialOffer: { isReferred: true, trialCreditsUsd: 5 } });

      expect(screen.queryByText(/to deploy your first container/i)).not.toBeInTheDocument();
      expect(screen.queryByText("You were referred to Akash Console")).not.toBeInTheDocument();
    });

    it("checks the referral code it was given", () => {
      const { useSignUpTrialOffer } = setup({ referralCode: "friendcode" });

      expect(useSignUpTrialOffer).toHaveBeenCalledWith("friendcode");
    });

    it("welcomes a referred visitor with the referral trial credits", () => {
      setup({ searchParams: { tab: "signup" }, trialOffer: { isReferred: true, trialCreditsUsd: 5 } });

      expect(screen.getByText("You were referred to Akash Console")).toBeInTheDocument();
      expect(screen.getByText("Create your account to start with $5 in free credits.")).toBeInTheDocument();
      expect(screen.getByText("$5 in credits to deploy your first containers. No card required.")).toBeInTheDocument();
    });
  });

  function setup(
    input: {
      searchParams?: {
        tab?: "login" | "signup" | "forgot-password";
        returnTo?: string;
        from?: string;
      };
      referralCode?: string;
      trialOffer?: SignUpTrialOffer;
      dependencies?: Partial<typeof DEPENDENCIES>;
    } = {}
  ) {
    const useSignUpTrialOffer = vi.fn<typeof DEPENDENCIES.useSignUpTrialOffer>(() => input.trialOffer ?? { isReferred: false, trialCreditsUsd: 1 });
    const authService = mock<AuthService>();
    let setRouterPageParams: (params: URLSearchParams) => void = () => {};
    const router = mock<NextRouter>({
      replace: vi.fn(url => {
        setRouterPageParams?.(new URL(url as string, "http://localunittest:8080").searchParams);
        return Promise.resolve(true);
      }),
      push: vi.fn().mockResolvedValue(true)
    });
    const checkSession = vi.fn(async () => undefined);
    const useUser: typeof DEPENDENCIES.useUser = () => mock<ReturnType<typeof DEPENDENCIES.useUser>>({ checkSession, isLoading: false, user: undefined });
    const navigateBack = vi.fn();
    const useReturnTo: typeof DEPENDENCIES.useReturnTo = () =>
      mock<ReturnType<typeof DEPENDENCIES.useReturnTo>>({
        returnTo: input.searchParams?.returnTo || input.searchParams?.from || "/",
        navigateWithReturnTo: vi.fn(),
        navigateBack,
        hasReturnTo: false,
        isDeploymentReturnTo: false
      });

    const params = new URLSearchParams();
    params.set("tab", input.searchParams?.tab || "login");
    if (input.searchParams?.from) params.set("from", input.searchParams.from);
    if (input.searchParams?.returnTo) params.set("returnTo", input.searchParams.returnTo);
    const useSearchParams = () => {
      const [pageParams, setPageParams] = useState(params);
      setRouterPageParams = setPageParams;
      return pageParams as ReadonlyURLSearchParams;
    };

    const renderAndWaitResponse = vi.fn<TurnstileRef["renderAndWaitResponse"]>().mockResolvedValue({ token: "test-captcha-token" });
    const abandonPendingChallenge = vi.fn<TurnstileRef["abandonPendingChallenge"]>();
    let notifyCaptchaDismissed: (() => void) | undefined;
    const Turnstile = vi.fn(({ turnstileRef, onDismissed }: { turnstileRef?: RefObject<TurnstileRef>; onDismissed?: () => void }) => {
      if (turnstileRef) {
        (turnstileRef as { current: TurnstileRef }).current = mock<TurnstileRef>({ renderAndWaitResponse, abandonPendingChallenge });
      }
      notifyCaptchaDismissed = onDismissed;
      return null;
    });
    const analyticsService = mock<AnalyticsService>();

    render(
      <TestContainerProvider services={{ authService: () => authService, analyticsService: () => analyticsService }}>
        <PasswordAuth
          referralCode={input.referralCode}
          dependencies={{
            ...MockComponents(DEPENDENCIES),
            ReferralWelcome: DEPENDENCIES.ReferralWelcome,
            TrialCreditsNotice: DEPENDENCIES.TrialCreditsNotice,
            useSignUpTrialOffer,
            useUser,
            useSearchParams,
            useRouter: () => router,
            useReturnTo,
            Turnstile,
            ...input.dependencies
          }}
        />
      </TestContainerProvider>
    );

    return {
      authService,
      useSignUpTrialOffer,
      analyticsService,
      router,
      checkSession,
      navigateBack,
      renderAndWaitResponse,
      abandonPendingChallenge,
      dismissCaptcha: () => notifyCaptchaDismissed?.()
    };
  }
});
