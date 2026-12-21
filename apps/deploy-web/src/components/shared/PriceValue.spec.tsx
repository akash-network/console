import { IntlProvider } from "react-intl";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";

import type { PricingContext } from "@src/hooks/usePricing/usePricing";
import { DEPENDENCIES, PriceValue } from "./PriceValue";

import { render, screen } from "@testing-library/react";

describe(PriceValue.name, () => {
  it("shows the digits of a price under a cent instead of rounding it to $0.00", () => {
    setup({ value: 0.00118 });

    expect(screen.getByText("$0.0012")).toBeInTheDocument();
  });

  it("rounds a price of a cent or more up to the next tenth of a cent before showing it in cents", () => {
    setup({ value: 1.2441 });

    expect(screen.getByText("$1.25")).toBeInTheDocument();
  });

  it("shows a zero price as $0.00", () => {
    setup({ value: 0 });

    expect(screen.getByText("$0.00")).toBeInTheDocument();
  });

  it("shows a spinner instead of an AKT price until the market price loads", () => {
    setup({ value: 2, denom: "uakt", usdPerUnit: 0, isMarketPriceLoaded: false });

    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
  });

  it("shows an ACT price without a spinner while the market price is still loading", () => {
    setup({ value: 1.2441, denom: "uact", usdPerUnit: 1, isMarketPriceLoaded: false });

    expect(screen.getByText("$1.25")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows an AKT price in dollars without a spinner once the market price loads", () => {
    setup({ value: 2, denom: "uakt", usdPerUnit: 0.5, isMarketPriceLoaded: true });

    expect(screen.getByText("$1.00")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  function setup(input: { value: number; denom?: string; usdPerUnit?: number; isMarketPriceLoaded?: boolean }) {
    const denom = input.denom ?? "uact";
    const usdPerUnit = input.usdPerUnit ?? 1;
    const usePricing: typeof DEPENDENCIES.usePricing = () =>
      mock<PricingContext>({
        isLoaded: input.isMarketPriceLoaded ?? true,
        getPriceForDenom: (requestedDenom: string) => (requestedDenom === denom ? usdPerUnit : 0)
      });

    render(
      <IntlProvider locale="en">
        <PriceValue value={input.value} denom={denom} dependencies={{ ...DEPENDENCIES, usePricing }} />
      </IntlProvider>
    );
  }
});
