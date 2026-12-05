import React from "react";
import type { PaymentMethod } from "@akashnetwork/http-sdk";
import { Alert, AlertDescription, AlertTitle } from "@akashnetwork/ui/components";
import { describe, expect, it, vi } from "bun:test";

import type { PaymentMethodsRowProps } from "./PaymentMethodsRow";
import { type PaymentMethodOperationError, PaymentMethodsView } from "./PaymentMethodsView";

import { fireEvent, render, screen } from "@testing-library/react";
import { createMockPaymentMethod } from "@tests/seeders/payment";

const MockPaymentMethodsRow = ({ paymentMethod, onSetPaymentMethodAsDefault, onRemovePaymentMethod, isDisabled, isReadOnly }: PaymentMethodsRowProps) => (
  <div data-testid={`payment-method-row-${paymentMethod.id}`}>
    <span>{paymentMethod.card?.last4}</span>
    {!isReadOnly && (
      <>
        <button disabled={isDisabled} onClick={() => onSetPaymentMethodAsDefault(paymentMethod.id)}>
          Set as Default
        </button>
        <button disabled={isDisabled} onClick={() => onRemovePaymentMethod(paymentMethod.id)}>
          Remove
        </button>
      </>
    )}
  </div>
);

const Passthrough = ({ children }: any) => <div>{children}</div>;
const MockSkeleton = ({ className }: any) => <div data-testid="skeleton" className={className} />;
const MockButton = ({ children, onClick, disabled, "aria-label": ariaLabel }: any) => (
  <button onClick={onClick} disabled={disabled} aria-label={ariaLabel}>
    {children}
  </button>
);

describe(PaymentMethodsView.name, () => {
  it("renders the payment methods under the Payment Method section with the default method note", () => {
    setup();

    expect(screen.getByRole("region", { name: "Payment Method" })).toBeInTheDocument();
    expect(screen.getByText("All transactions will be made using your default payment method.")).toBeInTheDocument();
  });

  it("renders a row for each payment method", () => {
    setup({ data: createMockPaymentMethods() });

    expect(screen.getByTestId("payment-method-row-pm_123")).toBeInTheDocument();
    expect(screen.getByTestId("payment-method-row-pm_456")).toBeInTheDocument();
  });

  it("shows the empty state when there are no payment methods", () => {
    setup({ data: [] });

    expect(screen.getByText("No payment methods yet")).toBeInTheDocument();
    expect(screen.getByText("Add a card to buy credits and turn on auto recharge.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add Payment Method" })).toBeEnabled();
    expect(screen.queryByTestId(/payment-method-row-/)).not.toBeInTheDocument();
    expect(screen.queryByText(/default payment method/)).not.toBeInTheDocument();
  });

  it("leaves a member who cannot manage billing the payment methods to read, without the add button or row actions", () => {
    setup({ data: createMockPaymentMethods(), canManageBilling: false });

    expect(screen.getByTestId("payment-method-row-pm_123")).toHaveTextContent("4242");
    expect(screen.getByText("Only owners, admins and billing members can change payment methods.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add Payment Method" })).not.toBeInTheDocument();
    expect(screen.queryByText("Set as Default")).not.toBeInTheDocument();
    expect(screen.queryByText("Remove")).not.toBeInTheDocument();
    expect(screen.queryByText(/default payment method/)).not.toBeInTheDocument();
  });

  it("tells a member who cannot manage billing who can add the first payment method", () => {
    setup({ data: [], canManageBilling: false });

    expect(screen.getByText("No payment methods yet")).toBeInTheDocument();
    expect(screen.getByText("Only owners, admins and billing members can change payment methods.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add Payment Method" })).not.toBeInTheDocument();
  });

  it("opens the add-payment-method flow when the add button is clicked", () => {
    const { openAddPaymentMethod } = setup();

    fireEvent.click(screen.getByRole("button", { name: "Add Payment Method" }));

    expect(openAddPaymentMethod).toHaveBeenCalledTimes(1);
  });

  it("disables the add button while an operation is in progress", () => {
    setup({ isInProgress: true });

    expect(screen.getByRole("button", { name: "Add Payment Method" })).toBeDisabled();
  });

  it("disables each row's actions while an operation is in progress", () => {
    setup({ data: createMockPaymentMethods(), isInProgress: true });

    expect(screen.getAllByText("Set as Default")[0]).toBeDisabled();
    expect(screen.getAllByText("Remove")[0]).toBeDisabled();
  });

  it("shows skeletons and no rows on first load", () => {
    setup({ isLoadingPaymentMethods: true, data: [] });

    expect(screen.getAllByTestId("skeleton").length).toBeGreaterThan(0);
    expect(screen.queryByText("No payment methods yet")).not.toBeInTheDocument();
    expect(screen.queryByTestId(/payment-method-row-/)).not.toBeInTheDocument();
  });

  it("calls onSetPaymentMethodAsDefault with the payment method id", () => {
    const { onSetPaymentMethodAsDefault } = setup({ data: createMockPaymentMethods() });

    fireEvent.click(screen.getAllByText("Set as Default")[0]);

    expect(onSetPaymentMethodAsDefault).toHaveBeenCalledWith("pm_123");
  });

  it("calls onRemovePaymentMethod with the payment method id", () => {
    const { onRemovePaymentMethod } = setup({ data: createMockPaymentMethods() });

    fireEvent.click(screen.getAllByText("Remove")[0]);

    expect(onRemovePaymentMethod).toHaveBeenCalledWith("pm_123");
  });

  it("shows no error alert when no operation has failed", () => {
    setup({ operationError: null });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the failed operation with its reason and suggested action", () => {
    setup({
      operationError: {
        title: "Couldn't remove payment method",
        message: "You don't have permission to perform this action.",
        userAction: "Contact support if you believe this is an error."
      }
    });

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Couldn't remove payment method");
    expect(alert).toHaveTextContent("You don't have permission to perform this action.");
    expect(alert).toHaveTextContent("Contact support if you believe this is an error.");
  });

  it("calls onDismissOperationError when the error is dismissed", () => {
    const { onDismissOperationError } = setup({
      operationError: { title: "Couldn't set default payment method", message: "An unexpected error occurred. Please try again." }
    });

    fireEvent.click(screen.getByRole("button", { name: "Dismiss error" }));

    expect(onDismissOperationError).toHaveBeenCalledTimes(1);
  });

  function createMockPaymentMethods(count = 2): PaymentMethod[] {
    const cards = [
      { id: "pm_123", last4: "4242", brand: "visa" },
      { id: "pm_456", last4: "5555", brand: "mastercard" },
      { id: "pm_789", last4: "6789", brand: "amex" }
    ];
    return cards
      .slice(0, count)
      .map(({ id, last4, brand }) =>
        createMockPaymentMethod({ id, isDefault: id === "pm_123", card: { last4, brand, exp_month: 12, exp_year: 2030, funding: "credit" } })
      );
  }

  function setup(
    input: {
      data?: PaymentMethod[];
      isLoadingPaymentMethods?: boolean;
      isInProgress?: boolean;
      operationError?: PaymentMethodOperationError | null;
      onSetPaymentMethodAsDefault?: ReturnType<typeof vi.fn>;
      onRemovePaymentMethod?: ReturnType<typeof vi.fn>;
      openAddPaymentMethod?: ReturnType<typeof vi.fn>;
      canManageBilling?: boolean;
    } = {}
  ) {
    const openAddPaymentMethod = input.openAddPaymentMethod ?? vi.fn();
    const onSetPaymentMethodAsDefault = input.onSetPaymentMethodAsDefault ?? vi.fn();
    const onRemovePaymentMethod = input.onRemovePaymentMethod ?? vi.fn();
    const onDismissOperationError = vi.fn();

    const dependencies: any = {
      useBillingActions: () => ({ openAddPaymentMethod }),
      useCanManageBilling: () => input.canManageBilling ?? true,
      PaymentMethodsRow: MockPaymentMethodsRow,
      Alert,
      AlertTitle,
      AlertDescription,
      Card: Passthrough,
      Skeleton: MockSkeleton,
      Button: MockButton
    };

    const renderResult = render(
      <PaymentMethodsView
        data={input.data ?? createMockPaymentMethods()}
        onSetPaymentMethodAsDefault={onSetPaymentMethodAsDefault}
        onRemovePaymentMethod={onRemovePaymentMethod}
        operationError={input.operationError ?? null}
        onDismissOperationError={onDismissOperationError}
        isLoadingPaymentMethods={input.isLoadingPaymentMethods ?? false}
        isInProgress={input.isInProgress ?? false}
        dependencies={dependencies}
      />
    );

    return { ...renderResult, openAddPaymentMethod, onSetPaymentMethodAsDefault, onRemovePaymentMethod, onDismissOperationError };
  }
});
