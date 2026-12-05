import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";
import type { AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { ReadonlyURLSearchParams } from "next/navigation";

import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import { gemmaTrialTemplate } from "@src/utils/templates";
import { UrlService } from "@src/utils/urlUtils";
import { DEPENDENCIES, OnboardingPickerPage } from "./OnboardingPickerPage";

import { act, render } from "@testing-library/react";
import { ComponentMock, MockComponents } from "@tests/unit/mocks";

const HELLO_WORLD_ID = "hello-world";
const SPACE_AGENT_ID = "akash-network-awesome-akash-Space-Agent";

type SheetProps = Parameters<typeof DEPENDENCIES.AddCreditsSheet>[0];
type IntentFirstPickerProps = Parameters<typeof DEPENDENCIES.IntentFirstPicker>[0];

describe(OnboardingPickerPage.name, () => {
  it("renders the question-first picker", () => {
    const { IntentFirstPicker } = setup({});

    expect(IntentFirstPicker).toHaveBeenCalled();
  });

  it("redirects to the auto-deploy intent when a template is deployed with credit left", () => {
    const { IntentFirstPicker, push, analyticsService } = setup({});

    act(() => pickerProps(IntentFirstPicker).onDeployTemplate(SPACE_AGENT_ID));

    expect(push).toHaveBeenCalledWith(UrlService.configureDeployment({ templateId: SPACE_AGENT_ID, sdlStrategy: "default", bidStrategy: "auto" }));
    expect(analyticsService.track).toHaveBeenCalledWith("onboarding_deploy_click", { category: "onboarding", option: SPACE_AGENT_ID });
  });

  it("deploys hello world from the question through the same auto-deploy intent and counts it as a deploy from the question", () => {
    const { IntentFirstPicker, push, analyticsService, markAutoDeployStart } = setup({});

    act(() => pickerProps(IntentFirstPicker).onDeployTemplate(HELLO_WORLD_ID, "question"));

    expect(markAutoDeployStart).toHaveBeenCalledWith(HELLO_WORLD_ID);
    expect(push).toHaveBeenCalledWith(UrlService.configureDeployment({ templateId: HELLO_WORLD_ID, sdlStrategy: "default", bidStrategy: "auto" }));
    expect(analyticsService.track).toHaveBeenCalledWith("onboarding_deploy_click", { category: "onboarding", option: HELLO_WORLD_ID, via: "question" });
  });

  it("redirects a model card deploy to the auto-deploy intent of its gpu-pinned template", () => {
    const { IntentFirstPicker, push } = setup({});

    act(() => pickerProps(IntentFirstPicker).onDeployTemplate(gemmaTrialTemplate.code));

    expect(push).toHaveBeenCalledWith(UrlService.configureDeployment({ templateId: "gemma-3-4b-v100", sdlStrategy: "default", bidStrategy: "auto" }));
  });

  it("flushes the deploy click before redirecting so it survives the navigation", () => {
    const { IntentFirstPicker, analyticsService } = setup({});

    act(() => pickerProps(IntentFirstPicker).onDeployTemplate(HELLO_WORLD_ID));

    expect(analyticsService.flush).toHaveBeenCalled();
  });

  it("tracks and flushes the custom image deploy click", () => {
    const { IntentFirstPicker, analyticsService } = setup({});

    act(() => pickerProps(IntentFirstPicker).onDeployImage());

    expect(analyticsService.track).toHaveBeenCalledWith("onboarding_deploy_click", { category: "onboarding", option: "custom-image" });
    expect(analyticsService.flush).toHaveBeenCalled();
  });

  it("opens the add-credits sheet for the out-of-credit funnel instead of redirecting when a template is deployed without credit", () => {
    const { IntentFirstPicker, AddCreditsSheet, push, analyticsService } = setup({ isOutOfCredit: true });

    expect(pickerProps(IntentFirstPicker).isOutOfCredit).toBe(true);
    act(() => pickerProps(IntentFirstPicker).onDeployTemplate(HELLO_WORLD_ID));

    expect(sheetProps(AddCreditsSheet)).toMatchObject({
      open: true,
      context: "out-of-credit",
      initialTab: "purchase",
      nextStepLabel: "Continue to deploy",
      description: "Your balance is too low to start a deployment. Add credits, then continue to deploy this template."
    });
    expect(push).not.toHaveBeenCalled();
    expect(analyticsService.track).toHaveBeenCalledWith("onboarding_deploy_click", { category: "onboarding", option: HELLO_WORLD_ID });
  });

  it("asks an account whose trial is unavailable for credits instead of redirecting, recorded apart from an account out of credit", () => {
    const { IntentFirstPicker, AddCreditsSheet, push, markAutoDeployStart } = setup({ isTrialUnavailable: true });

    expect(pickerProps(IntentFirstPicker).isOutOfCredit).toBe(true);
    act(() => pickerProps(IntentFirstPicker).onDeployTemplate(HELLO_WORLD_ID));

    expect(sheetProps(AddCreditsSheet)).toMatchObject({
      open: true,
      context: "trial-unavailable",
      initialTab: "purchase",
      nextStepLabel: "Continue to deploy",
      description: "A free trial isn't available for this account. Add credits, then continue to deploy this template."
    });
    expect(push).not.toHaveBeenCalled();
    expect(markAutoDeployStart).not.toHaveBeenCalled();
  });

  it("deploys the template once an account whose trial is unavailable has added credits", () => {
    const { IntentFirstPicker, AddCreditsSheet, push, markAutoDeployStart } = setup({ isTrialUnavailable: true });

    act(() => pickerProps(IntentFirstPicker).onDeployTemplate(HELLO_WORLD_ID));
    act(() => sheetProps(AddCreditsSheet).onDone(100));

    expect(markAutoDeployStart).toHaveBeenCalledWith(HELLO_WORLD_ID);
    expect(push).toHaveBeenCalledWith(UrlService.configureDeployment({ templateId: HELLO_WORLD_ID, sdlStrategy: "default", bidStrategy: "auto" }));
  });

  it("offers an account with a normal trial and credit left a deploy, not a purchase", () => {
    const { IntentFirstPicker } = setup({});

    expect(pickerProps(IntentFirstPicker).isOutOfCredit).toBe(false);
  });

  it.each([HELLO_WORLD_ID, SPACE_AGENT_ID])("deploys %s once credits are added after it was deployed without credit", templateId => {
    const { IntentFirstPicker, AddCreditsSheet, push, markAutoDeployStart } = setup({ isOutOfCredit: true });

    act(() => pickerProps(IntentFirstPicker).onDeployTemplate(templateId));
    expect(markAutoDeployStart).not.toHaveBeenCalled();
    act(() => sheetProps(AddCreditsSheet).onDone(100));

    expect(markAutoDeployStart).toHaveBeenCalledWith(templateId);
    expect(push).toHaveBeenCalledWith(UrlService.configureDeployment({ templateId, sdlStrategy: "default", bidStrategy: "auto" }));
  });

  it("keeps the add-credits sheet open when it reports itself open", () => {
    const { IntentFirstPicker, AddCreditsSheet } = setup({ isOutOfCredit: true });

    act(() => pickerProps(IntentFirstPicker).onDeployTemplate(HELLO_WORLD_ID));
    act(() => sheetProps(AddCreditsSheet).onOpenChange(true));

    expect(sheetProps(AddCreditsSheet).open).toBe(true);
  });

  it("closes the add-credits sheet when the sheet requests to close", () => {
    const { IntentFirstPicker, AddCreditsSheet } = setup({ isOutOfCredit: true });

    act(() => pickerProps(IntentFirstPicker).onDeployTemplate(HELLO_WORLD_ID));
    act(() => sheetProps(AddCreditsSheet).onOpenChange(false));

    expect(sheetProps(AddCreditsSheet).open).toBe(false);
  });

  it("closes the add-credits sheet without deploying when a coupon is redeemed", () => {
    const { IntentFirstPicker, AddCreditsSheet, push } = setup({ isOutOfCredit: true });

    act(() => pickerProps(IntentFirstPicker).onDeployTemplate(HELLO_WORLD_ID));
    act(() => sheetProps(AddCreditsSheet).onRedeemed!());

    expect(sheetProps(AddCreditsSheet).open).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });

  it("opens the coupon tab from the picker's coupon link with the sheet's default description and label", () => {
    const { IntentFirstPicker, AddCreditsSheet } = setup({ isTrialing: true, isHackathonsEnabled: true });

    act(() => pickerProps(IntentFirstPicker).onRedeemCoupon!());

    expect(sheetProps(AddCreditsSheet)).toMatchObject({ open: true, context: "hackathon-coupon", initialTab: "coupon" });
    expect(sheetProps(AddCreditsSheet).description).toBeUndefined();
    expect(sheetProps(AddCreditsSheet).nextStepLabel).toBeUndefined();
  });

  it("closes the hackathon coupon sheet without deploying when a purchase completes", () => {
    const { IntentFirstPicker, AddCreditsSheet, push } = setup({ isTrialing: true, isHackathonsEnabled: true });

    act(() => pickerProps(IntentFirstPicker).onRedeemCoupon!());
    act(() => sheetProps(AddCreditsSheet).onDone(100));

    expect(sheetProps(AddCreditsSheet).open).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });

  it.each([
    { isTrialing: false, isHackathonsEnabled: true },
    { isTrialing: true, isHackathonsEnabled: false }
  ])("offers no coupon link when trialing is $isTrialing and hackathons is $isHackathonsEnabled", ({ isTrialing, isHackathonsEnabled }) => {
    const { IntentFirstPicker } = setup({ isTrialing, isHackathonsEnabled });

    expect(pickerProps(IntentFirstPicker).onRedeemCoupon).toBeUndefined();
  });

  it("opens the coupon tab from the redeemCoupon deep link and strips the param", () => {
    const { AddCreditsSheet, replace } = setup({ isTrialing: true, isHackathonsEnabled: true, searchParams: "redeemCoupon=true" });

    expect(sheetProps(AddCreditsSheet)).toMatchObject({ open: true, initialTab: "coupon" });
    expect(replace).toHaveBeenCalledWith(UrlService.onboardingPicker(), { scroll: false });
  });

  it("keeps the picked intent when it strips the coupon deep link", () => {
    const { replace } = setup({ isTrialing: true, isHackathonsEnabled: true, searchParams: "intent=tools&redeemCoupon=true" });

    expect(replace).toHaveBeenCalledWith(UrlService.onboardingPicker({ intent: "tools" }), { scroll: false });
  });

  it.each([
    { isTrialing: true, isHackathonsEnabled: false },
    { isTrialing: false, isHackathonsEnabled: true }
  ])("ignores the redeemCoupon param when trialing is $isTrialing and hackathons is $isHackathonsEnabled", ({ isTrialing, isHackathonsEnabled }) => {
    const { AddCreditsSheet, replace } = setup({ isTrialing, isHackathonsEnabled, searchParams: "redeemCoupon=true" });

    expect(sheetProps(AddCreditsSheet).open).toBe(false);
    expect(replace).not.toHaveBeenCalled();
  });

  function pickerProps(IntentFirstPicker: ReturnType<typeof vi.fn>) {
    return IntentFirstPicker.mock.calls.at(-1)![0] as IntentFirstPickerProps;
  }

  function sheetProps(AddCreditsSheet: ReturnType<typeof vi.fn>) {
    return AddCreditsSheet.mock.calls.at(-1)![0] as SheetProps;
  }

  function setup(input: { searchParams?: string; isTrialing?: boolean; isHackathonsEnabled?: boolean; isOutOfCredit?: boolean; isTrialUnavailable?: boolean }) {
    const push = vi.fn();
    const replace = vi.fn();
    const markAutoDeployStart = vi.fn();
    const IntentFirstPicker = vi.fn(ComponentMock);
    const AddCreditsSheet = vi.fn(ComponentMock);
    const analyticsService = mock<AnalyticsService>();

    const useRouter: typeof DEPENDENCIES.useRouter = () => mock<AppRouterInstance>({ push, replace });
    const useSearchParams: typeof DEPENDENCIES.useSearchParams = () => new URLSearchParams(input.searchParams ?? "") as ReadonlyURLSearchParams;
    const useWallet: typeof DEPENDENCIES.useWallet = () => mock<ReturnType<typeof DEPENDENCIES.useWallet>>({ isTrialing: input.isTrialing ?? true });
    const useFlag: typeof DEPENDENCIES.useFlag = flag => flag === "hackathons" && !!input.isHackathonsEnabled;
    const useServices: typeof DEPENDENCIES.useServices = () => mock<ReturnType<typeof DEPENDENCIES.useServices>>({ urlService: UrlService, analyticsService });

    render(
      <OnboardingPickerPage
        dependencies={MockComponents(DEPENDENCIES, {
          useRouter,
          useSearchParams,
          useWallet,
          useFlag,
          useServices,
          useIsOutOfDeployCredit: () => input.isOutOfCredit ?? false,
          useIsTrialUnavailable: () => input.isTrialUnavailable ?? false,
          useMarkAutoDeployStart: () => markAutoDeployStart,
          IntentFirstPicker,
          AddCreditsSheet
        })}
      />
    );

    return { IntentFirstPicker, AddCreditsSheet, push, replace, analyticsService, markAutoDeployStart };
  }
});
