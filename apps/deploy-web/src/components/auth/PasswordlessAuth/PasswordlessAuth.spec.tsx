import type { ReactNode, RefObject } from "react";
import { useState } from "react";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { TurnstileRef } from "@src/components/turnstile/Turnstile";
import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import type { SignUpTrialOffer } from "../SignUpTrialOffer/SignUpTrialOffer";
import { DEPENDENCIES, PasswordlessAuth } from "./PasswordlessAuth";

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ComponentMock, MockComponents } from "@tests/unit/mocks";
import { TestContainerProvider } from "@tests/unit/TestContainerProvider";

describe(PasswordlessAuth.name, () => {
  it("renders the entry screen when the URL has no step", () => {
    const EmailCodeStartMock = vi.fn(ComponentMock);
    const EmailCodeVerifyMock = vi.fn(ComponentMock);
    setup({ dependencies: { EmailCodeStart: EmailCodeStartMock as never, EmailCodeVerify: EmailCodeVerifyMock as never } });

    expect(EmailCodeStartMock).toHaveBeenCalled();
    expect(EmailCodeVerifyMock).not.toHaveBeenCalled();
  });

  it("renders the verify screen prefilled with the known email when the URL step is verify", () => {
    const EmailCodeVerifyMock = vi.fn(ComponentMock);
    setup({ step: "verify", initialEmail: "alice@example.com", dependencies: { EmailCodeVerify: EmailCodeVerifyMock as never } });

    expect(EmailCodeVerifyMock).toHaveBeenLastCalledWith(expect.objectContaining({ email: "alice@example.com" }), expect.anything());
  });

  it("pushes step=verify to the URL when EmailCodeStart calls onStarted", () => {
    const EmailCodeStartMock = vi.fn(ComponentMock);
    const { push } = setup({ dependencies: { EmailCodeStart: EmailCodeStartMock as never } });

    act(() => EmailCodeStartMock.mock.lastCall![0].onStarted("alice@example.com"));

    expect(push).toHaveBeenCalledWith(expect.stringContaining("step=verify"), undefined, { shallow: true });
  });

  it("persists the email when EmailCodeStart calls onStarted", () => {
    const EmailCodeStartMock = vi.fn(ComponentMock);
    const { onEmailChange } = setup({ dependencies: { EmailCodeStart: EmailCodeStartMock as never } });

    act(() => EmailCodeStartMock.mock.lastCall![0].onStarted("alice@example.com"));

    expect(onEmailChange).toHaveBeenCalledWith("alice@example.com");
  });

  it("removes the step param from the URL when EmailCodeVerify calls onEditEmail", () => {
    const EmailCodeVerifyMock = vi.fn(ComponentMock);
    const { replace } = setup({ step: "verify", initialEmail: "alice@example.com", dependencies: { EmailCodeVerify: EmailCodeVerifyMock as never } });

    act(() => EmailCodeVerifyMock.mock.lastCall![0].onEditEmail());

    expect(replace).toHaveBeenCalledWith(expect.not.stringContaining("step"), undefined, { shallow: true });
  });

  it("redirects to the entry screen when the URL step is verify but no email is known", () => {
    const { replace } = setup({ step: "verify", initialEmail: "" });

    expect(replace).toHaveBeenCalledWith(expect.not.stringContaining("step"), undefined, { shallow: true });
  });

  it("resets the persisted flow and refreshes the session when EmailCodeVerify calls onVerified", async () => {
    const EmailCodeVerifyMock = vi.fn(ComponentMock);
    const { onFlowReset, checkSession } = setup({
      step: "verify",
      initialEmail: "alice@example.com",
      dependencies: { EmailCodeVerify: EmailCodeVerifyMock as never }
    });

    await act(async () => {
      await EmailCodeVerifyMock.mock.lastCall![0].onVerified();
    });

    expect(onFlowReset).toHaveBeenCalled();
    expect(checkSession).toHaveBeenCalled();
  });

  it("navigates back once the user is authenticated and the session is re-validated", async () => {
    const { navigateBack } = setup({ authenticated: true });

    await vi.waitFor(() => expect(navigateBack).toHaveBeenCalled());
  });

  it("does not navigate back before the session re-validation settles", () => {
    const { navigateBack } = setup({ authenticated: true, sessionRevalidation: "pending" });

    expect(navigateBack).not.toHaveBeenCalled();
  });

  it("renders the login form instead of navigating back when re-validation clears a stale user", async () => {
    const EmailCodeStartMock = vi.fn(ComponentMock);
    const { navigateBack, checkSession } = setup({
      authenticated: true,
      sessionRevalidation: "expired",
      dependencies: { EmailCodeStart: EmailCodeStartMock as never }
    });

    await vi.waitFor(() => expect(EmailCodeStartMock).toHaveBeenCalled());

    expect(checkSession).toHaveBeenCalled();
    expect(navigateBack).not.toHaveBeenCalled();
  });

  it("does not re-check the session when there is no cached user to revalidate", () => {
    const { checkSession } = setup();

    expect(checkSession).not.toHaveBeenCalled();
  });

  it("shows the login form without navigating back when re-validation fails transiently", async () => {
    const EmailCodeStartMock = vi.fn(ComponentMock);
    const { navigateBack } = setup({
      authenticated: true,
      sessionRevalidation: "errored",
      dependencies: { EmailCodeStart: EmailCodeStartMock as never }
    });

    await vi.waitFor(() => expect(EmailCodeStartMock).toHaveBeenCalled());

    expect(navigateBack).not.toHaveBeenCalled();
  });

  it("renders the boot loader instead of the auth forms when authenticated", () => {
    const EmailCodeStartMock = vi.fn(ComponentMock);
    const EmailCodeVerifyMock = vi.fn(ComponentMock);
    const BootLoadingMock = vi.fn(ComponentMock);
    setup({
      authenticated: true,
      step: "verify",
      initialEmail: "alice@example.com",
      dependencies: {
        EmailCodeStart: EmailCodeStartMock as never,
        EmailCodeVerify: EmailCodeVerifyMock as never,
        BootLoading: BootLoadingMock as never
      }
    });

    expect(BootLoadingMock).toHaveBeenCalled();
    expect(EmailCodeStartMock).not.toHaveBeenCalled();
    expect(EmailCodeVerifyMock).not.toHaveBeenCalled();
  });

  it("does not redirect to entry for an authenticated user even when the email is missing", () => {
    const { replace } = setup({ authenticated: true, step: "verify", initialEmail: "" });

    expect(replace).not.toHaveBeenCalled();
  });

  it("redirects to entry on a missing-email verify step when a stale user's re-check errors", async () => {
    const { replace } = setup({ authenticated: true, sessionRevalidation: "errored", step: "verify", initialEmail: "" });

    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith(expect.not.stringContaining("step"), undefined, { shallow: true }));
  });

  it("provides a captcha-token getter that resolves to the Turnstile token", async () => {
    const EmailCodeStartMock = vi.fn(ComponentMock);
    setup({ dependencies: { EmailCodeStart: EmailCodeStartMock as never } });

    const { getCaptchaToken } = EmailCodeStartMock.mock.lastCall![0];
    const token = await getCaptchaToken();

    expect(token).toBe("test-captcha-token");
  });

  it("does not hand a captcha token to a screen the user has left", async () => {
    const EmailCodeVerifyMock = vi.fn(ComponentMock);
    const { renderAndWaitResponse, abandonPendingChallenge } = setup({
      step: "verify",
      initialEmail: "alice@example.com",
      dependencies: { EmailCodeVerify: EmailCodeVerifyMock as never }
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
    const receiveCaptchaToken = vi.fn();

    const { getCaptchaToken, onEditEmail } = EmailCodeVerifyMock.mock.lastCall![0];
    getCaptchaToken().then(receiveCaptchaToken, () => undefined);
    await act(async () => onEditEmail());
    await act(async () => solvePendingCaptcha({ token: "test-captcha-token" }));

    expect(receiveCaptchaToken).not.toHaveBeenCalled();
  });

  it("abandons the pending captcha challenge when the widget is dismissed", async () => {
    const { abandonPendingChallenge, dismissCaptcha } = setup();

    await act(async () => dismissCaptcha());

    expect(abandonPendingChallenge).toHaveBeenCalled();
  });

  it("shows the standard trial credit subtext without a referral welcome", () => {
    setup();

    expect(screen.getByText("$1 credit to deploy your first container. No card required.")).toBeInTheDocument();
    expect(screen.queryByText("You were referred to Akash Console")).not.toBeInTheDocument();
  });

  it("checks the referral code it was given", () => {
    const { useSignUpTrialOffer } = setup({ referralCode: "friendcode" });

    expect(useSignUpTrialOffer).toHaveBeenCalledWith("friendcode");
  });

  it("welcomes a referred visitor with the referral trial credits", () => {
    setup({ trialOffer: { isReferred: true, trialCreditsUsd: 5 } });

    expect(screen.getByText("You were referred to Akash Console")).toBeInTheDocument();
    expect(screen.getByText("Create your account to start with $5 in free credits.")).toBeInTheDocument();
    expect(screen.getByText("$5 in credits to deploy your first containers. No card required.")).toBeInTheDocument();
  });

  it("hides the referral welcome and the trial credits on the verify screen", () => {
    setup({ step: "verify", initialEmail: "user@example.com", trialOffer: { isReferred: true, trialCreditsUsd: 5 } });

    expect(screen.queryByText("You were referred to Akash Console")).not.toBeInTheDocument();
    expect(screen.queryByText(/to deploy your first container/i)).not.toBeInTheDocument();
  });

  it("tracks terms_link_clk when the Terms link is clicked", async () => {
    const { analyticsService } = setup({ dependencies: { Link: AnchorLink as never } });

    await userEvent.click(screen.getByRole("link", { name: "Terms" }));

    expect(analyticsService.track).toHaveBeenCalledWith("terms_link_clk", "GA");
  });

  it("tracks privacy_policy_link_clk when the Privacy Policy link is clicked", async () => {
    const { analyticsService } = setup({ dependencies: { Link: AnchorLink as never } });

    await userEvent.click(screen.getByRole("link", { name: "Privacy Policy" }));

    expect(analyticsService.track).toHaveBeenCalledWith("privacy_policy_link_clk", "GA");
  });

  function setup(
    input: {
      initialEmail?: string;
      step?: string;
      authenticated?: boolean;
      /**
       * "valid" (default) keeps the user after re-validation, "expired" clears it, "pending" never
       * settles, "errored" keeps the stale user but surfaces an error (transient re-fetch failure).
       */
      sessionRevalidation?: "valid" | "expired" | "pending" | "errored";
      referralCode?: string;
      trialOffer?: SignUpTrialOffer;
      dependencies?: Partial<typeof DEPENDENCIES>;
    } = {}
  ) {
    const useSignUpTrialOffer = vi.fn<typeof DEPENDENCIES.useSignUpTrialOffer>(() => input.trialOffer ?? { isReferred: false, trialCreditsUsd: 1 });
    const analyticsService = mock<AnalyticsService>();
    const onEmailChange = vi.fn();
    const onFlowReset = vi.fn();
    const navigateBack = vi.fn();
    const push = vi.fn();
    const replace = vi.fn();
    const params = new URLSearchParams();
    if (input.step) params.set("step", input.step);
    const initialUser = input.authenticated ? mock<NonNullable<ReturnType<typeof DEPENDENCIES.useUser>["user"]>>({ userId: "user-1" }) : undefined;
    let clearUser: () => void = () => undefined;
    let failRevalidation: () => void = () => undefined;
    const checkSession = vi.fn(async () => {
      if (input.sessionRevalidation === "pending") return new Promise<undefined>(() => undefined);
      if (input.sessionRevalidation === "expired") clearUser();
      if (input.sessionRevalidation === "errored") failRevalidation();
      return undefined;
    });
    const useUser: typeof DEPENDENCIES.useUser = () => {
      const [user, setUser] = useState(initialUser);
      const [error, setError] = useState<Error | undefined>(undefined);
      clearUser = () => setUser(undefined);
      failRevalidation = () => setError(new Error("network down"));
      return mock<ReturnType<typeof DEPENDENCIES.useUser>>({
        checkSession,
        isLoading: false,
        user,
        error
      });
    };
    const useReturnTo: typeof DEPENDENCIES.useReturnTo = () =>
      mock<ReturnType<typeof DEPENDENCIES.useReturnTo>>({
        returnTo: "/",
        navigateWithReturnTo: vi.fn(),
        navigateBack,
        hasReturnTo: false,
        isDeploymentReturnTo: false
      });
    const useRouter: typeof DEPENDENCIES.useRouter = (() => ({ push, replace, pathname: "/login" })) as never;
    const useSearchParams: typeof DEPENDENCIES.useSearchParams = (() => params) as never;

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

    render(
      <TestContainerProvider services={{ analyticsService: () => analyticsService }}>
        <PasswordlessAuth
          initialEmail={input.initialEmail ?? ""}
          onEmailChange={onEmailChange}
          onFlowReset={onFlowReset}
          referralCode={input.referralCode}
          dependencies={{
            ...MockComponents(DEPENDENCIES),
            ReferralWelcome: DEPENDENCIES.ReferralWelcome,
            TrialCreditsNotice: DEPENDENCIES.TrialCreditsNotice,
            useSignUpTrialOffer,
            useUser,
            useReturnTo,
            useRouter,
            useSearchParams,
            Turnstile,
            ...input.dependencies
          }}
        />
      </TestContainerProvider>
    );

    return {
      analyticsService,
      useSignUpTrialOffer,
      onEmailChange,
      onFlowReset,
      checkSession,
      navigateBack,
      push,
      replace,
      renderAndWaitResponse,
      abandonPendingChallenge,
      dismissCaptcha: () => notifyCaptchaDismissed?.()
    };
  }
});

/** Renders Link dependency as a real anchor so click handlers are exercised in tests. */
function AnchorLink({ children, onClick }: { children: ReactNode; onClick?: () => void }) {
  return (
    <a href="#" onClick={onClick}>
      {children}
    </a>
  );
}
