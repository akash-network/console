import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DEPENDENCIES } from "./TrialGpuOffer";
import { TrialGpuOffer } from "./TrialGpuOffer";

import { fireEvent, render, screen } from "@testing-library/react";

describe(TrialGpuOffer.name, () => {
  it("says what the GPU costs by the hour and the day, and how long the smallest top-up runs it", () => {
    setup({ hourlyPriceUsd: 1.38, topUpMinAmountUsd: 20 });

    expect(screen.getByRole("region", { name: "What this GPU costs" })).toHaveTextContent(
      "This GPU deployment costs about $1.38 an hour ($33.12 a day).The smallest top-up, $20.00, runs it for about 14 hours."
    );
  });

  it("says a GPU-only price leaves out the rest of the deployment", () => {
    setup({ hourlyPriceUsd: 0.56, isGpuOnlyPrice: true, topUpMinAmountUsd: 20 });

    expect(screen.getByRole("region", { name: "What this GPU costs" })).toHaveTextContent(
      "The GPUs for this deployment cost about $0.56 an hour ($13.44 a day). CPU, memory and storage are extra.The smallest top-up, $20.00, covers the GPUs alone for about 35 hours."
    );
  });

  it.each([
    { hourlyPriceUsd: 40, runtime: "less than an hour" },
    { hourlyPriceUsd: 20, runtime: "about 1 hour." },
    { hourlyPriceUsd: 10, runtime: "about 2 hours." },
    { hourlyPriceUsd: 20 / 48, runtime: "about 48 hours." },
    { hourlyPriceUsd: 0.05, runtime: "about 16 days." }
  ])("runs the smallest top-up for $runtime at $hourlyPriceUsd an hour", ({ hourlyPriceUsd, runtime }) => {
    setup({ hourlyPriceUsd, topUpMinAmountUsd: 20 });

    expect(screen.getByText(/The smallest top-up/)).toHaveTextContent(`runs it for ${runtime}`);
  });

  it("names only the smallest top-up while the GPU has no known price", () => {
    setup({ topUpMinAmountUsd: 25 });

    expect(screen.getByText("The smallest top-up is $25.00.")).toBeInTheDocument();
    expect(screen.queryByText(/an hour/)).not.toBeInTheDocument();
  });

  it("links a trial with credit left to a deployment without a GPU", () => {
    const { onBackToTrial } = setup({});
    const link = screen.getByRole("link", { name: "Deploy Hello World instead" });
    link.addEventListener("click", event => event.preventDefault());

    fireEvent.click(link);

    expect(link).toHaveAttribute("href", "/new-deployment/configure?templateId=hello-world&bid-strategy=auto");
    expect(onBackToTrial).toHaveBeenCalledOnce();
  });

  it.each([
    { case: "the trial credit is spent", coversOpeningDeposit: false, offersWayBack: true },
    { case: "the sheet withholds it", coversOpeningDeposit: true, offersWayBack: false }
  ])("offers no way back when $case", ({ coversOpeningDeposit, offersWayBack }) => {
    setup({ coversOpeningDeposit, offersWayBack });

    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  function setup(input: {
    hourlyPriceUsd?: number;
    isGpuOnlyPrice?: boolean;
    topUpMinAmountUsd?: number;
    coversOpeningDeposit?: boolean;
    offersWayBack?: boolean;
  }) {
    const onBackToTrial = vi.fn();
    const useWallet: typeof DEPENDENCIES.useWallet = () =>
      mock<ReturnType<typeof DEPENDENCIES.useWallet>>({ topUpMinAmountUsd: input.topUpMinAmountUsd ?? 20 });

    render(
      <TrialGpuOffer
        hourlyPriceUsd={input.hourlyPriceUsd}
        isGpuOnlyPrice={input.isGpuOnlyPrice}
        deploymentUrl="/new-deployment/configure?templateId=hello-world&bid-strategy=auto"
        offersWayBack={input.offersWayBack ?? true}
        onBackToTrial={onBackToTrial}
        dependencies={{ useWallet, useCoversOpeningDeposit: () => input.coversOpeningDeposit ?? true }}
      />
    );

    return { onBackToTrial };
  }
});
