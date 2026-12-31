import { describe, expect, it, vi } from "vitest";

import type { AddCreditsAmountValue } from "./AddCreditsAmountFields";
import { AddCreditsAmountFields } from "./AddCreditsAmountFields";

import { fireEvent, render, screen } from "@testing-library/react";

describe(AddCreditsAmountFields.name, () => {
  it("emits the chosen predefined amount and clears the custom amount", () => {
    const { onChange } = setup({ value: { predefinedAmount: "", customAmount: "75" } });

    fireEvent.click(screen.getByRole("radio", { name: "100" }));

    expect(onChange).toHaveBeenCalledWith({ predefinedAmount: "100", customAmount: "" });
  });

  it("emits the custom amount and clears the predefined amount", () => {
    const { onChange } = setup({ value: { predefinedAmount: "100", customAmount: "" } });

    fireEvent.change(screen.getByLabelText("custom-amount"), { target: { value: "42" } });

    expect(onChange).toHaveBeenCalledWith({ predefinedAmount: "", customAmount: "42" });
  });

  it("states the smallest top-up next to the amounts, and only once", () => {
    setup({ value: { predefinedAmount: "", customAmount: "" }, minAmount: 20 });

    expect(screen.getByText("The smallest top-up is $20")).toBeInTheDocument();
    expect(screen.queryByText(/minimum/)).not.toBeInTheDocument();
  });

  it("keeps the minimum on the custom amount when the smallest top-up is already stated elsewhere", () => {
    setup({ value: { predefinedAmount: "", customAmount: "" }, minAmount: 100, isSmallestTopUpStated: true });

    expect(screen.getByText(/minimum 100/)).toBeInTheDocument();
    expect(screen.queryByText(/smallest top-up/)).not.toBeInTheDocument();
  });

  it("holds the custom amount to the minimum", () => {
    setup({ value: { predefinedAmount: "", customAmount: "" }, minAmount: 100 });

    expect(screen.getByLabelText("custom-amount")).toHaveAttribute("min", "100");
    expect(screen.getByLabelText("custom-amount")).toHaveAttribute("step", "0.01");
  });

  it("renders the inline validation error when provided", () => {
    setup({ value: { predefinedAmount: "", customAmount: "5" }, error: "Minimum amount is $20" });

    expect(screen.getByRole("alert")).toHaveTextContent("Minimum amount is $20");
  });

  it("renders no validation error by default", () => {
    setup({ value: { predefinedAmount: "", customAmount: "50" } });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("reports a committed predefined amount", () => {
    const { onAmountCommit } = setup({ value: { predefinedAmount: "", customAmount: "" } });

    fireEvent.click(screen.getByRole("radio", { name: "100" }));

    expect(onAmountCommit).toHaveBeenCalledWith(100, false);
  });

  it("reports a committed custom amount on blur", () => {
    const { onAmountCommit } = setup({ value: { predefinedAmount: "", customAmount: "250" } });

    fireEvent.blur(screen.getByLabelText("custom-amount"));

    expect(onAmountCommit).toHaveBeenCalledWith(250, true);
  });

  it("does not report an empty custom amount on blur", () => {
    const { onAmountCommit } = setup({ value: { predefinedAmount: "", customAmount: "" } });

    fireEvent.blur(screen.getByLabelText("custom-amount"));

    expect(onAmountCommit).not.toHaveBeenCalled();
  });

  it("sizes each preset in days of the deployment the credits are for", () => {
    setup({ value: { predefinedAmount: "", customAmount: "" }, deploymentDailyCostUsd: 20 });

    expect(screen.getByRole("radio", { name: "100 about 5 days of this deployment" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "500 about 25 days of this deployment" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "1000 about 50 days of this deployment" })).toBeInTheDocument();
  });

  it("leaves the presets as plain amounts without a deployment to size them for", () => {
    setup({ value: { predefinedAmount: "", customAmount: "" } });

    expect(screen.queryByText(/of this deployment/)).not.toBeInTheDocument();
  });

  function setup(input: {
    value: AddCreditsAmountValue;
    minAmount?: number;
    isSmallestTopUpStated?: boolean;
    error?: string;
    onAmountCommit?: (amount: number, isCustom: boolean) => void;
    deploymentDailyCostUsd?: number;
  }) {
    const onChange = vi.fn();
    const onAmountCommit = input.onAmountCommit ?? vi.fn();
    render(
      <AddCreditsAmountFields
        value={input.value}
        onChange={onChange}
        minAmount={input.minAmount ?? 20}
        isSmallestTopUpStated={input.isSmallestTopUpStated}
        error={input.error}
        onAmountCommit={onAmountCommit}
        deploymentDailyCostUsd={input.deploymentDailyCostUsd}
      />
    );
    return { onChange, onAmountCommit };
  }
});
