import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { PlacementType } from "@src/types";
import { MAX_RUNTIME_LIMIT_HOURS, MAX_RUNTIME_LIMIT_INCREMENT_HOURS } from "@src/utils/runtimeLimitUtils";
import { UrlService } from "@src/utils/urlUtils";
import type { DEPENDENCIES } from "./ReviewAndDeployModal";
import { ReviewAndDeployModal } from "./ReviewAndDeployModal";
import type { FundingImpact } from "./useFundingImpact";
import type { ReviewRow } from "./useReviewRows";

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

describe(ReviewAndDeployModal.name, () => {
  it("lists one row per selected placement with provider and price", () => {
    setup({
      rows: [{ placementId: "p1", placementName: "placement-1", region: "Any region", providerName: "Dune Networks", price: { amount: "100", denom: "uakt" } }]
    });
    expect(screen.getByText("placement-1 · Any region")).toBeInTheDocument();
    expect(screen.getByText("Dune Networks")).toBeInTheDocument();
    expect(screen.getAllByTestId("price")).toHaveLength(2);
  });

  it("prices per placement and total by the hour when the deployment uses a GPU", () => {
    setup({ hasGpu: true });
    screen.getAllByTestId("price").forEach(price => expect(price).toHaveTextContent("hourly"));
  });

  it("prices per placement and total by the month for a CPU-only deployment", () => {
    setup({ hasGpu: false });
    screen.getAllByTestId("price").forEach(price => expect(price).toHaveTextContent("monthly"));
  });

  it("keeps the real prices and the funding impact on a reservation, and says the deploy still pays as usual", () => {
    setup({ isOnReservation: true });

    expect(screen.getAllByTestId("price").length).toBeGreaterThan(0);
    expect(screen.getByText("1 of 1 placement priced")).toBeInTheDocument();
    expect(screen.getByTestId("funding-impact-section")).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent("On your 8× H100 reservationPreview data");
    expect(screen.getByRole("note")).toHaveTextContent("This deploy isn't billed to your reservation, so it takes a deposit and pays the price above.");
    expect(screen.queryByText(/Included/)).not.toBeInTheDocument();
    expect(screen.queryByText(/No deposit/)).not.toBeInTheDocument();
  });

  it("says the deploy is included in the reservation, with no deposit, when the tab deploys on that reservation, so its wallet pays", () => {
    setup({ isOnReservation: true, isPaidByReservation: true });

    expect(screen.getByRole("note")).toHaveTextContent("On your 8× H100 reservation");
    expect(screen.getByRole("note")).toHaveTextContent("Included in your reservation, no deposit: your reservation's monthly fee covers this deploy.");
    expect(screen.queryByText("Preview data")).not.toBeInTheDocument();
    expect(screen.queryByText(/takes a deposit/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("funding-impact-section")).not.toBeInTheDocument();
  });

  it("keeps the deposit and the funding impact off the reservation's provider even when the tab deploys on the reservation", () => {
    setup({ isOnReservation: true, isPaidByReservation: true, selections: { p1: "akash1other/55/1/2" } });

    expect(screen.getByRole("note")).toHaveTextContent("Not on your 8× H100 reservation");
    expect(screen.queryByText(/Included in your reservation/)).not.toBeInTheDocument();
    expect(screen.getByTestId("funding-impact-section")).toBeInTheDocument();
  });

  it("keeps the funding impact without a reservation even when the tab deploys on the reservation", () => {
    setup({ isOnReservation: false, isPaidByReservation: true });

    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.getByTestId("funding-impact-section")).toBeInTheDocument();
  });

  it("says the deploy runs on the open market when the picked provider isn't the reservation's", () => {
    setup({ isOnReservation: true, selections: { p1: "akash1other/55/1/2" } });

    expect(screen.getByRole("note")).toHaveTextContent("Not on your 8× H100 reservation");
    expect(screen.getByRole("note")).toHaveTextContent("this deploy runs on the open market and pays the price above");
    expect(screen.queryByText(/On your 8× H100 reservation/)).not.toBeInTheDocument();
    expect(screen.getByTestId("funding-impact-section")).toBeInTheDocument();
  });

  it("names the reservation only when every placement is on its provider", () => {
    setup({ isOnReservation: true, selections: { p1: "akash1a/55/1/2", p2: "akash1other/55/2/1" } });

    expect(screen.getByRole("note")).toHaveTextContent("Not on your 8× H100 reservation");
  });

  it("names no reservation before a provider is picked", () => {
    setup({ isOnReservation: true, selections: {} });

    expect(screen.getByRole("note")).toHaveTextContent("Not on your 8× H100 reservation");
  });

  it("keeps prices and the funding impact without a reservation, with no reservation note", () => {
    setup({ isOnReservation: false });

    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.getByTestId("funding-impact-section")).toBeInTheDocument();
    expect(screen.getByText("1 of 1 placement priced")).toBeInTheDocument();
  });

  it("confirms with onConfirm", async () => {
    const onConfirm = vi.fn();
    setup({ onConfirm });
    await userEvent.click(screen.getByRole("button", { name: /confirm and deploy/i }));
    expect(onConfirm).toHaveBeenCalled();
  });

  it("goes back with onBack, reporting the funding state the review showed", async () => {
    const onBack = vi.fn();
    setup({ onBack, fundingImpact: visibleFundingImpact({ state: "not-enough-available" }) });
    await userEvent.click(screen.getByRole("button", { name: /back to marketplace/i }));
    expect(onBack).toHaveBeenCalledWith("not-enough-available", { needsCreditsForGpu: false });
  });

  it("goes back with an unknown funding state while the funding impact is still loading", async () => {
    const onBack = vi.fn();
    setup({ onBack, fundingImpact: { kind: "loading" } });
    await userEvent.click(screen.getByRole("button", { name: /back to marketplace/i }));
    expect(onBack).toHaveBeenCalledWith(null, { needsCreditsForGpu: false });
  });

  it("reports that the review asked a trial for credits to run a GPU", async () => {
    const onBack = vi.fn();
    setup({ onBack, hasGpu: true, isGpuLocked: true, fundingImpact: visibleFundingImpact({ state: "trial" }) });

    await userEvent.click(screen.getByRole("button", { name: /back to marketplace/i }));

    expect(onBack).toHaveBeenCalledWith("trial", { needsCreditsForGpu: true });
  });

  it("says by how much a trial deployment is over its credit and how long it still runs", () => {
    setup({ fundingImpact: shortTrialImpact({ overUsd: 21.5, requiredUsd: 72, coveredUsd: 50.5, neededHours: 24, coveredHours: 16.8 }) });

    expect(screen.getByText("$21.50 more than your trial credit covers")).toBeInTheDocument();
    expect(screen.getByText(/Running this for/)).toHaveTextContent(
      "Running this for about 24 hours takes about $72.00 and your trial credit covers $50.50. You can still deploy it now, and it runs for about 16 hours before it stops."
    );
  });

  it.each([
    { coveredHours: 1.9, expected: "it runs for 1 hour before it stops" },
    { coveredHours: 0.9, expected: "it runs for less than an hour before it stops" }
  ])("says $expected when the trial credit buys $coveredHours hours", ({ coveredHours, expected }) => {
    setup({ fundingImpact: shortTrialImpact({ coveredHours }) });
    expect(screen.getByText(/Running this for/)).toHaveTextContent(expected);
  });

  it("still lets a trial short on credit confirm the deploy", async () => {
    const onConfirm = vi.fn();
    setup({ onConfirm, fundingImpact: shortTrialImpact() });

    await userEvent.click(screen.getByRole("button", { name: /confirm and deploy/i }));

    expect(onConfirm).toHaveBeenCalled();
  });

  it("offers a trial short on credit to add credits from the notice", async () => {
    const { openAddCredits } = setup({ fundingImpact: shortTrialImpact() });

    await userEvent.click(screen.getByRole("button", { name: "Add credits" }));

    expect(openAddCredits).toHaveBeenCalledWith(
      expect.objectContaining({ initialTab: "purchase", context: "review_trial_credit_short", suggestFirstDeployment: false })
    );
  });

  it("shows no trial shortfall on a review whose credit covers the deployment", () => {
    setup({ fundingImpact: visibleFundingImpact({ state: "not-enough-available" }) });

    expect(screen.queryByText(/more than your trial credit covers/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add credits" })).not.toBeInTheDocument();
  });

  it("asks a trial for GPU credits rather than reporting a shortfall as well", () => {
    setup({ hasGpu: true, isGpuLocked: true, fundingImpact: shortTrialImpact() });

    expect(screen.getByText("GPUs aren't included in your free trial")).toBeInTheDocument();
    expect(screen.queryByText(/more than your trial credit covers/)).not.toBeInTheDocument();
  });

  it("tells a trial user up front that their trial credit covers the deployment and needs no payment", () => {
    setup({ fundingImpact: visibleFundingImpact({ state: "trial", trialDurationHours: 12 }) });

    expect(screen.getByText("Covered by your free trial credit")).toBeInTheDocument();
    expect(screen.getByText(/Confirming uses trial credit and needs no payment/)).toHaveTextContent("close automatically after 12 hours");
  });

  it.each(["funded", "crosses-threshold", "no-payment-method", "not-enough-available"] as const)(
    "does not claim trial coverage when the funding state is %s",
    state => {
      setup({ fundingImpact: visibleFundingImpact({ state }) });
      expect(screen.queryByText("Covered by your free trial credit")).not.toBeInTheDocument();
    }
  );

  it("tells a user without a card up front that their credits cover the deployment", () => {
    setup({ fundingImpact: visibleFundingImpact({ state: "no-payment-method" }) });

    expect(screen.getByText("Covered by your credits")).toBeInTheDocument();
    expect(screen.getByText("You don't need a card to confirm.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /confirm and deploy/i })).toBeEnabled();
  });

  it.each(["funded", "crosses-threshold", "trial", "not-enough-available"] as const)("does not mention a missing card when the funding state is %s", state => {
    setup({ fundingImpact: visibleFundingImpact({ state }) });
    expect(screen.queryByText("Covered by your credits")).not.toBeInTheDocument();
  });

  it("leaves credits out of a deploy the reservation pays for", () => {
    setup({ isOnReservation: true, isPaidByReservation: true, fundingImpact: visibleFundingImpact({ state: "no-payment-method" }) });
    expect(screen.queryByText("Covered by your credits")).not.toBeInTheDocument();
  });

  it("does not claim credit coverage for a GPU that needs credits added first", () => {
    setup({ hasGpu: true, isGpuLocked: true, fundingImpact: visibleFundingImpact({ state: "no-payment-method" }) });
    expect(screen.queryByText("Covered by your credits")).not.toBeInTheDocument();
  });

  it("does not claim trial coverage while the funding impact is unknown", () => {
    setup({ fundingImpact: { kind: "loading" } });
    expect(screen.queryByText("Covered by your free trial credit")).not.toBeInTheDocument();
  });

  it("asks a trial to add credits instead of deploying a GPU the trial doesn't include", async () => {
    const { openAddCredits } = setup({ hasGpu: true, isGpuLocked: true });

    expect(screen.getByText("GPUs aren't included in your free trial")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /confirm and deploy/i })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Add credits to deploy" }));

    expect(openAddCredits).toHaveBeenCalledWith(expect.objectContaining({ initialTab: "purchase", context: "review_trial_gpu_locked" }));
  });

  it.each([
    { case: "the picked bids cost", fundingImpact: visibleFundingImpact({ dailyCostUsd: 72 }), hourlyPriceUsd: 3 },
    { case: "nothing while their cost is unknown", fundingImpact: { kind: "loading" } as const, hourlyPriceUsd: undefined }
  ])("opens the add credits sheet saying $case", async ({ fundingImpact, hourlyPriceUsd }) => {
    const { openAddCredits } = setup({ hasGpu: true, isGpuLocked: true, fundingImpact });

    await userEvent.click(screen.getByRole("button", { name: "Add credits to deploy" }));

    expect(openAddCredits).toHaveBeenCalledWith(expect.objectContaining({ trialGpu: { hourlyPriceUsd } }));
  });

  it("quotes no price in the add credits sheet while a placement is still unpriced", async () => {
    const { openAddCredits } = setup({
      hasGpu: true,
      isGpuLocked: true,
      pricedCount: 1,
      totalCount: 2,
      fundingImpact: visibleFundingImpact({ dailyCostUsd: 72 })
    });

    await userEvent.click(screen.getByRole("button", { name: "Add credits to deploy" }));

    expect(openAddCredits).toHaveBeenCalledWith(expect.objectContaining({ trialGpu: { hourlyPriceUsd: undefined } }));
  });

  it.each([
    { case: "a trial on a locked GPU", isGpuLocked: true, trialGpu: { hourlyPriceUsd: 3 } },
    { case: "an account that can deploy the GPU", isGpuLocked: false, trialGpu: undefined }
  ])("tells the funding summary about the GPU only for $case", ({ isGpuLocked, trialGpu }) => {
    const { FundingImpactReviewSection } = setup({ hasGpu: true, isGpuLocked, fundingImpact: visibleFundingImpact({ dailyCostUsd: 72 }) });

    expect(FundingImpactReviewSection.mock.lastCall?.[0].trialGpu).toEqual(trialGpu);
  });

  it("does not claim trial coverage for a GPU deployment the trial doesn't include", () => {
    setup({ hasGpu: true, isGpuLocked: true, fundingImpact: visibleFundingImpact({ state: "trial", trialDurationHours: 12 }) });

    expect(screen.queryByText("Covered by your free trial credit")).not.toBeInTheDocument();
  });

  it("lets a trial deploy a CPU-only deployment while GPUs aren't included in the trial", () => {
    setup({ hasGpu: false, isGpuLocked: true });

    expect(screen.queryByText("GPUs aren't included in your free trial")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /confirm and deploy/i })).toBeInTheDocument();
  });

  it("lets a paying account deploy a GPU", () => {
    setup({ hasGpu: true, isGpuLocked: false });

    expect(screen.queryByRole("button", { name: "Add credits to deploy" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /confirm and deploy/i })).toBeInTheDocument();
  });

  it("shows no spinner on Confirm and deploy while nothing is pending", () => {
    setup({});

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows the deploy pending and lets neither button be pressed while it is handed to the api", () => {
    setup({ isDeploying: true });

    expect(screen.getByRole("button", { name: "Deploying…" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /confirm and deploy/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /back to marketplace/i })).toBeDisabled();
  });

  it("tells the user a sent deploy goes on without the page and where to follow it", () => {
    setup({ isDeploying: true, isDeployTakingLong: true, continuesWithoutPage: true });

    expect(screen.getByRole("status")).toHaveTextContent(/^Still deploying. It keeps going if you leave this page, and you can follow it in Deployments.$/);
    expect(screen.getByRole("link", { name: "Deployments" })).toHaveAttribute("href", UrlService.deploymentList());
  });

  it("asks the user to stay on the page while a step of the deploy still depends on it", () => {
    setup({ isDeploying: true, isDeployTakingLong: true, continuesWithoutPage: false });

    expect(screen.getByRole("status")).toHaveTextContent(/^Still deploying. Keep this page open until it finishes.$/);
    expect(screen.queryByRole("link", { name: "Deployments" })).not.toBeInTheDocument();
  });

  it("offers a retry and a way back to the bids instead of the pending deploy once a deploy takes long", () => {
    setup({ isDeploying: true, isDeployTakingLong: true });

    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Back to bids" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Deploying…" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /back to marketplace/i })).not.toBeInTheDocument();
  });

  it("retries a deploy taking long with onRetryDeploy", async () => {
    const onRetryDeploy = vi.fn();
    setup({ isDeploying: true, isDeployTakingLong: true, onRetryDeploy });

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(onRetryDeploy).toHaveBeenCalled();
  });

  it("goes back to the bids from a deploy taking long with onBackToBids", async () => {
    const onBackToBids = vi.fn();
    const onBack = vi.fn();
    setup({ isDeploying: true, isDeployTakingLong: true, onBackToBids, onBack });

    await userEvent.click(screen.getByRole("button", { name: "Back to bids" }));

    expect(onBackToBids).toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled();
  });

  it("disables Confirm and deploy when a selected placement is no longer priced", () => {
    setup({
      rows: [
        { placementId: "p1", placementName: "placement-1", providerName: "Dune Networks", price: { amount: "100", denom: "uakt" } },
        { placementId: "p2", placementName: "placement-2", providerName: "Polaris", price: undefined }
      ],
      pricedCount: 1,
      totalCount: 2
    });
    expect(screen.getByRole("button", { name: /confirm and deploy/i })).toBeDisabled();
  });

  it("shows the funding impact for the reviewed rows and the effective runtime limit", () => {
    const { useFundingImpact, rows } = setup({ runtimeLimitHours: 12, fundingImpact: visibleFundingImpact() });
    expect(useFundingImpact).toHaveBeenCalledWith({ rows, runtimeLimitHours: 12 });
    expect(screen.getByTestId("funding-impact-section")).toHaveTextContent("visible · limit 12");
  });

  it("shows the funding impact without a limit when runtime limits are not offered", () => {
    const { useFundingImpact, rows } = setup({ runtimeLimitHours: 12, isWalletReady: false });
    expect(useFundingImpact).toHaveBeenCalledWith({ rows, runtimeLimitHours: undefined });
    expect(screen.getByTestId("funding-impact-section")).toHaveTextContent("hidden · no limit");
  });

  describe("runtime limit", () => {
    it("offers the runtime limit section by default", () => {
      setup({});
      expect(screen.getByTestId("runtime-limit-section")).toBeInTheDocument();
    });

    it("offers the runtime limit section to a trial user", () => {
      setup({ isTrialing: true });
      expect(screen.getByTestId("runtime-limit-section")).toBeInTheDocument();
    });

    it("hides the runtime limit section until the wallet is provisioned", () => {
      setup({ isWalletReady: false });
      expect(screen.queryByTestId("runtime-limit-section")).not.toBeInTheDocument();
    });

    it("deploys without patching settings when no limit was chosen", async () => {
      const onConfirm = vi.fn();
      const { mutateAsync } = setup({ onConfirm });

      await userEvent.click(screen.getByRole("button", { name: /confirm and deploy/i }));

      expect(mutateAsync).not.toHaveBeenCalled();
      expect(onConfirm).toHaveBeenCalled();
    });

    it("patches the runtime limit before deploying", async () => {
      const onConfirm = vi.fn();
      const { mutateAsync } = setup({ onConfirm, runtimeLimitHours: 12 });

      await userEvent.click(screen.getByRole("button", { name: /confirm and deploy/i }));

      expect(mutateAsync).toHaveBeenCalledWith({ runtimeLimitHours: 12 });
      await waitFor(() => expect(onConfirm).toHaveBeenCalled());
    });

    it("surfaces a failed patch and does not deploy", async () => {
      const onConfirm = vi.fn();
      const { enqueueSnackbar } = setup({ onConfirm, runtimeLimitHours: 12, patchError: new Error("nope") });

      await userEvent.click(screen.getByRole("button", { name: /confirm and deploy/i }));

      await waitFor(() => expect(enqueueSnackbar).toHaveBeenCalled());
      expect(onConfirm).not.toHaveBeenCalled();
    });

    it("does not patch a leftover limit before the wallet is provisioned", async () => {
      const onConfirm = vi.fn();
      const { mutateAsync } = setup({ onConfirm, runtimeLimitHours: 12, isWalletReady: false });

      await userEvent.click(screen.getByRole("button", { name: /confirm and deploy/i }));

      expect(mutateAsync).not.toHaveBeenCalled();
      expect(onConfirm).toHaveBeenCalled();
    });

    it("blocks both actions while the patch is in flight", () => {
      setup({ runtimeLimitHours: 12, isPatchPending: true });

      expect(screen.getByRole("button", { name: /confirm and deploy/i })).toBeDisabled();
      expect(screen.getByRole("button", { name: /back to marketplace/i })).toBeDisabled();
    });

    it("does not patch when the stored limit already matches the requested one", async () => {
      const onConfirm = vi.fn();
      const { mutateAsync } = setup({ onConfirm, runtimeLimitHours: 12, storedRuntimeLimitHours: 12 });

      await userEvent.click(screen.getByRole("button", { name: /confirm and deploy/i }));

      expect(mutateAsync).not.toHaveBeenCalled();
      expect(onConfirm).toHaveBeenCalled();
    });

    it("removes the stored limit when confirming with the limit turned off", async () => {
      const onConfirm = vi.fn();
      const { mutateAsync } = setup({ onConfirm, runtimeLimitHours: undefined, storedRuntimeLimitHours: 12 });

      await userEvent.click(screen.getByRole("button", { name: /confirm and deploy/i }));

      expect(mutateAsync.mock.calls).toEqual([[{ runtimeLimitHours: null }]]);
      await waitFor(() => expect(onConfirm).toHaveBeenCalled());
    });

    it("removes the stored limit before writing a lower one, on a fresh mount that never wrote it", async () => {
      const { mutateAsync } = setup({ runtimeLimitHours: 24, storedRuntimeLimitHours: 48 });

      await userEvent.click(screen.getByRole("button", { name: /confirm and deploy/i }));

      expect(mutateAsync.mock.calls).toEqual([[{ runtimeLimitHours: null }], [{ runtimeLimitHours: 24 }]]);
    });

    it("waits for the stored limit to be read before allowing a deploy", () => {
      setup({ runtimeLimitHours: 24, isStoredSettingLoading: true });

      expect(screen.getByRole("button", { name: /confirm and deploy/i })).toBeDisabled();
      expect(screen.getByRole("status")).toBeInTheDocument();
    });

    it("clears the stored limit first when it could not be read", async () => {
      const { mutateAsync } = setup({ runtimeLimitHours: 24, storedSettingError: new Error("offline") });

      await userEvent.click(screen.getByRole("button", { name: /confirm and deploy/i }));

      expect(mutateAsync.mock.calls).toEqual([[{ runtimeLimitHours: null }], [{ runtimeLimitHours: 24 }]]);
    });

    it("leaves a stored limit alone before the wallet is provisioned", async () => {
      const onConfirm = vi.fn();
      const { mutateAsync } = setup({ onConfirm, storedRuntimeLimitHours: 48, isWalletReady: false });

      await userEvent.click(screen.getByRole("button", { name: /confirm and deploy/i }));

      expect(mutateAsync).not.toHaveBeenCalled();
      expect(onConfirm).toHaveBeenCalled();
    });

    it("deploys when the stored limit cannot be read before the wallet is provisioned", async () => {
      const onConfirm = vi.fn();
      const { mutateAsync } = setup({ onConfirm, isWalletReady: false, storedSettingError: new Error("offline") });

      await userEvent.click(screen.getByRole("button", { name: /confirm and deploy/i }));

      expect(mutateAsync).not.toHaveBeenCalled();
      expect(onConfirm).toHaveBeenCalled();
    });

    it("says the limit was removed but not replaced when only the second patch fails", async () => {
      const onConfirm = vi.fn();
      const { enqueueSnackbar } = setup({ onConfirm, runtimeLimitHours: 24, storedRuntimeLimitHours: 48, secondPatchError: new Error("offline") });

      await userEvent.click(screen.getByRole("button", { name: /confirm and deploy/i }));

      await waitFor(() => expect(enqueueSnackbar).toHaveBeenCalled());
      const [[snackbar]] = enqueueSnackbar.mock.calls;
      render(snackbar);
      expect(screen.getByText("Runtime limit removed but not replaced")).toBeInTheDocument();
      expect(onConfirm).not.toHaveBeenCalled();
    });

    it("blocks deploying while the limit is switched on with no hours entered", async () => {
      setup({});

      await userEvent.click(screen.getByRole("button", { name: /turn on runtime limit/i }));

      expect(screen.getByRole("button", { name: /confirm and deploy/i })).toBeDisabled();
    });

    it("raises a committed limit directly on a retry", async () => {
      const { mutateAsync, setRuntimeLimitHours } = setup({ runtimeLimitHours: 12 });

      await userEvent.click(screen.getByRole("button", { name: /confirm and deploy/i }));
      setRuntimeLimitHours(24);
      mutateAsync.mockClear();
      await userEvent.click(screen.getByRole("button", { name: /confirm and deploy/i }));

      expect(mutateAsync.mock.calls).toEqual([[{ runtimeLimitHours: 24 }]]);
    });

    it("caps a restored limit above the runtime ceiling in what it shows and what it patches", async () => {
      const onConfirm = vi.fn();
      const { mutateAsync } = setup({ onConfirm, runtimeLimitHours: 48, maxInitialHours: 24 });

      expect(screen.getByTestId("runtime-limit-value")).toHaveTextContent("24");
      expect(screen.getByTestId("funding-impact-section")).toHaveTextContent("hidden · limit 24");

      await userEvent.click(screen.getByRole("button", { name: /confirm and deploy/i }));

      expect(mutateAsync.mock.calls).toEqual([[{ runtimeLimitHours: 24 }]]);
      await waitFor(() => expect(onConfirm).toHaveBeenCalled());
    });
  });

  function setup(input: {
    rows?: ReviewRow[];
    pricedCount?: number;
    totalCount?: number;
    hasGpu?: boolean;
    onConfirm?: () => void;
    onBack?: (fundingState: string | null, shown: { needsCreditsForGpu: boolean }) => void;
    fundingImpact?: FundingImpact;
    onRetryDeploy?: () => void;
    onBackToBids?: () => void;
    isDeploying?: boolean;
    isDeployTakingLong?: boolean;
    continuesWithoutPage?: boolean;
    runtimeLimitHours?: number;
    storedRuntimeLimitHours?: number;
    isStoredSettingLoading?: boolean;
    storedSettingError?: Error;
    isTrialing?: boolean;
    isWalletReady?: boolean;
    isGpuLocked?: boolean;
    maxInitialHours?: number;
    isPatchPending?: boolean;
    patchError?: Error;
    secondPatchError?: Error;
    isOnReservation?: boolean;
    isPaidByReservation?: boolean;
    selections?: Record<string, string>;
  }) {
    const rows = input.rows ?? [
      { placementId: "p1", placementName: "placement-1", region: "Any region", providerName: "Dune Networks", price: { amount: "100", denom: "uakt" } }
    ];
    const useReviewRows: typeof DEPENDENCIES.useReviewRows = () => ({
      rows,
      pricedCount: input.pricedCount ?? rows.filter(row => row.price).length,
      totalCount: input.totalCount ?? rows.length
    });
    const PricePerTimeUnit: typeof DEPENDENCIES.PricePerTimeUnit = ({ showAsHourly }) => <span data-testid="price">{showAsHourly ? "hourly" : "monthly"}</span>;
    const useDeploymentHasGpu: typeof DEPENDENCIES.useDeploymentHasGpu = () => input.hasGpu ?? false;
    const RuntimeLimitReviewSection: typeof DEPENDENCIES.RuntimeLimitReviewSection = ({ isLimited, onLimitedChange, value, onChange }) => (
      <div data-testid="runtime-limit-section">
        <button
          onClick={() => {
            onLimitedChange(!isLimited);
            onChange(isLimited ? undefined : 24);
          }}
        >
          {isLimited ? "Turn off runtime limit" : "Turn on runtime limit"}
        </button>
        <span data-testid="runtime-limit-value">{value}</span>
      </div>
    );
    const useFundingImpact = vi.fn<typeof DEPENDENCIES.useFundingImpact>(() => input.fundingImpact ?? { kind: "hidden" });
    const FundingImpactReviewSection = vi.fn(({ impact, runtimeLimitHours }: Parameters<typeof DEPENDENCIES.FundingImpactReviewSection>[0]) => (
      <div data-testid="funding-impact-section">
        {impact.kind} · {runtimeLimitHours === undefined ? "no limit" : `limit ${runtimeLimitHours}`}
      </div>
    ));
    const useTrialGate: typeof DEPENDENCIES.useTrialGate = () => ({
      isRestricted: input.isTrialing ?? false,
      isWalletReady: input.isWalletReady ?? true,
      isGpuLocked: input.isGpuLocked ?? false
    });
    const openAddCredits = vi.fn();
    const useAddCredits: typeof DEPENDENCIES.useAddCredits = () => openAddCredits;
    const useRuntimeLimitCeiling: typeof DEPENDENCIES.useRuntimeLimitCeiling = () => ({
      maxInitialHours: input.maxInitialHours ?? MAX_RUNTIME_LIMIT_INCREMENT_HOURS,
      maxTotalHours: MAX_RUNTIME_LIMIT_HOURS
    });

    let patchCalls = 0;
    const mutateAsync = vi.fn().mockImplementation(() => {
      patchCalls++;
      if (input.patchError) return Promise.reject(input.patchError);
      if (input.secondPatchError && patchCalls === 2) return Promise.reject(input.secondPatchError);
      return Promise.resolve();
    });
    const mutation = Object.assign(mock<ReturnType<typeof DEPENDENCIES.useUpdateDeploymentSettingMutation>>(), {
      mutateAsync,
      isPending: input.isPatchPending ?? false
    });
    const useUpdateDeploymentSettingMutation: typeof DEPENDENCIES.useUpdateDeploymentSettingMutation = () => mutation;

    type StoredSetting = ReturnType<typeof DEPENDENCIES.useDeploymentSettingQuery>;
    const storedSetting = Object.assign(mock<StoredSetting>(), {
      data:
        input.isStoredSettingLoading || input.storedSettingError
          ? undefined
          : Object.assign(mock<NonNullable<StoredSetting["data"]>>(), { runtimeLimitHours: input.storedRuntimeLimitHours ?? null }),
      isFetching: input.isStoredSettingLoading ?? false,
      error: input.storedSettingError ?? null
    });
    const useDeploymentSettingQuery: typeof DEPENDENCIES.useDeploymentSettingQuery = () => storedSetting;

    const enqueueSnackbar = vi.fn();
    const useSnackbar: typeof DEPENDENCIES.useSnackbar = () => mock<ReturnType<typeof DEPENDENCIES.useSnackbar>>({ enqueueSnackbar });
    const Snackbar: typeof DEPENDENCIES.Snackbar = ({ title }) => <span>{title}</span>;

    const modal = (runtimeLimitHours: number | undefined) => (
      <ReviewAndDeployModal
        open
        isDeploying={input.isDeploying ?? false}
        isDeployTakingLong={input.isDeployTakingLong ?? false}
        continuesWithoutPage={input.continuesWithoutPage ?? false}
        dseq="55"
        placements={[mock<PlacementType>({ id: "p1", name: "placement-1", regions: [] })]}
        selections={input.selections ?? { p1: "akash1a/55/1/2" }}
        runtimeLimitHours={runtimeLimitHours}
        onRuntimeLimitHoursChange={vi.fn()}
        onConfirm={input.onConfirm ?? vi.fn()}
        onBack={input.onBack ?? vi.fn()}
        onRetryDeploy={input.onRetryDeploy ?? vi.fn()}
        onBackToBids={input.onBackToBids ?? vi.fn()}
        dependencies={{
          useReviewRows,
          PricePerTimeUnit,
          useDeploymentHasGpu,
          useFundingImpact,
          FundingImpactReviewSection,
          RuntimeLimitReviewSection,
          useTrialGate,
          useAddCredits,
          useRuntimeLimitCeiling,
          useDeploymentSettingQuery,
          useUpdateDeploymentSettingMutation,
          useSnackbar,
          Snackbar,
          useTabReservationId: () => (input.isPaidByReservation ? "r1" : undefined),
          useReservationDeploy: () =>
            input.isOnReservation
              ? mock<NonNullable<ReturnType<typeof DEPENDENCIES.useReservationDeploy>>>({
                  reservation: {
                    id: "r1",
                    providerAddress: "akash1a",
                    gpuModel: "H100",
                    gpuCount: 8,
                    startsAt: "2027-01-01",
                    endsAt: "2027-12-31",
                    monthlyFeeCents: 100
                  }
                })
              : null
        }}
      />
    );

    const { rerender } = render(modal(input.runtimeLimitHours));
    const setRuntimeLimitHours = (runtimeLimitHours: number | undefined) => rerender(modal(runtimeLimitHours));

    return { mutateAsync, enqueueSnackbar, setRuntimeLimitHours, useFundingImpact, rows, openAddCredits, FundingImpactReviewSection };
  }

  function shortTrialImpact(overrides?: Partial<NonNullable<Extract<FundingImpact, { kind: "visible" }>["trialShortfall"]>>): FundingImpact {
    return visibleFundingImpact({
      state: "not-enough-available",
      availableAfterUsd: null,
      trialShortfall: { overUsd: 21.5, requiredUsd: 72, coveredUsd: 50.5, neededHours: 24, coveredHours: 16.8, ...overrides }
    });
  }

  function visibleFundingImpact(overrides?: Partial<Extract<FundingImpact, { kind: "visible" }>>): FundingImpact {
    return {
      kind: "visible",
      state: "funded",
      escrowUsd: 144,
      dailyCostUsd: 72,
      availableNowUsd: 200,
      availableAfterUsd: 56,
      thresholdUsd: null,
      chargeUsd: 100,
      cardLabel: null,
      trialDurationHours: 24,
      trialShortfall: null,
      ...overrides
    };
  }
});
