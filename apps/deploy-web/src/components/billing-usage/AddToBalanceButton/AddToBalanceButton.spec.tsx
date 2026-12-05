import { describe, expect, it, vi } from "bun:test";

import type { AccountStatus } from "@src/types/user";
import { AddToBalanceButton, DEPENDENCIES } from "./AddToBalanceButton";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { accountActionGatesFor } from "@tests/unit/accountActionGates";
import { MockComponents } from "@tests/unit/mocks";

describe(AddToBalanceButton.name, () => {
  it("opens the add credits sheet and cleans the url when openPayment is true", () => {
    const { mockReplace } = setup({ searchParamsGet: key => (key === "openPayment" ? "true" : null), defaultPaymentMethod: { id: "pm_123" } });

    expect(mockReplace).toHaveBeenCalledWith("/billing", { scroll: false });
    expect(screen.getByTestId("add-credits-sheet")).toBeInTheDocument();
  });

  it("does not open the add credits sheet when openPayment is absent", () => {
    const { mockReplace } = setup({ searchParamsGet: () => null });

    expect(mockReplace).not.toHaveBeenCalled();
    expect(screen.queryByTestId("add-credits-sheet")).not.toBeInTheDocument();
  });

  it("opens the add credits sheet even without a default payment method", () => {
    setup({ searchParamsGet: key => (key === "openPayment" ? "true" : null), defaultPaymentMethod: undefined });

    expect(screen.getByTestId("add-credits-sheet")).toBeInTheDocument();
  });

  it("does not open while the default payment method is still loading", () => {
    const { mockReplace } = setup({
      searchParamsGet: key => (key === "openPayment" ? "true" : null),
      defaultPaymentMethod: { id: "pm_123" },
      isLoadingDefaultPaymentMethod: true
    });

    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("opens the add credits sheet from the Add to Balance button", () => {
    setup({ searchParamsGet: () => null });

    fireEvent.click(screen.getByRole("button", { name: /add to balance/i }));

    expect(screen.getByTestId("add-credits-sheet")).toBeInTheDocument();
  });

  it("is disabled for a suspended account", () => {
    setup({ searchParamsGet: () => null, accountStatus: "suspended" });

    fireEvent.click(screen.getByRole("button", { name: /add to balance/i }));

    expect(screen.getByRole("button", { name: /add to balance/i })).toBeDisabled();
    expect(screen.queryByTestId("add-credits-sheet")).not.toBeInTheDocument();
  });

  it("renders nothing for a member who cannot manage billing, even when openPayment is true", () => {
    setup({ searchParamsGet: key => (key === "openPayment" ? "true" : null), canManageBilling: false });

    expect(screen.queryByRole("button", { name: /add to balance/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId("add-credits-sheet")).not.toBeInTheDocument();
  });

  it("closes the sheet once its own confirmation of a purchase is dismissed", () => {
    const { MockAddCreditsSheet } = setup({ searchParamsGet: () => null });
    fireEvent.click(screen.getByRole("button", { name: /add to balance/i }));

    act(() => MockAddCreditsSheet.mock.calls.at(-1)![0].onDone(100, 10));

    expect(screen.queryByTestId("add-credits-sheet")).not.toBeInTheDocument();
  });

  it("asks the sheet to suggest a first deployment, since billing names no next step of its own", () => {
    const { MockAddCreditsSheet } = setup({ searchParamsGet: () => null });

    expect(MockAddCreditsSheet.mock.calls.at(-1)![0].suggestFirstDeployment).toBe(true);
  });

  it("records the sheet as opened from the billing page's add to balance button", () => {
    const { MockAddCreditsSheet } = setup({ searchParamsGet: () => null });

    expect(MockAddCreditsSheet.mock.calls.at(-1)![0].context).toBe("billing_add_to_balance");
  });

  function setup(input: {
    searchParamsGet?: (key: string) => string | null;
    routerReplace?: ReturnType<typeof vi.fn>;
    defaultPaymentMethod?: { id: string };
    isLoadingDefaultPaymentMethod?: boolean;
    isWalletBalanceLoading?: boolean;
    canManageBilling?: boolean;
    accountStatus?: AccountStatus;
  }) {
    const mockReplace = input.routerReplace ?? vi.fn();
    const mockSearchParams = { get: vi.fn(input.searchParamsGet ?? (() => null)) };
    const mockRouter = { replace: mockReplace, push: vi.fn() };

    const MockAddCreditsSheet = vi.fn((props: Parameters<typeof DEPENDENCIES.AddCreditsSheet>[0]) =>
      props.open ? <div data-testid="add-credits-sheet" /> : null
    );
    const MockButton = vi.fn(({ children, ...props }: Parameters<typeof DEPENDENCIES.Button>[0]) => <button {...props}>{children}</button>);

    const dependencies = {
      ...MockComponents(DEPENDENCIES),
      useDefaultPaymentMethodQuery: vi.fn(() => ({ data: input.defaultPaymentMethod, isLoading: input.isLoadingDefaultPaymentMethod ?? false })),
      useWalletBalance: vi.fn(() => ({ balance: null, isLoading: input.isWalletBalanceLoading ?? false, refetch: vi.fn() })),
      useSearchParams: vi.fn(() => mockSearchParams),
      useRouter: vi.fn(() => mockRouter),
      useServices: vi.fn(() => ({ urlService: { billing: () => "/billing" } })),
      useCanManageBilling: () => input.canManageBilling ?? true,
      Button: MockButton,
      AddCreditsSheet: MockAddCreditsSheet,
      AccountSpendGate: accountActionGatesFor(input.accountStatus ?? "active").AccountSpendGate
    } as unknown as typeof DEPENDENCIES;

    render(<AddToBalanceButton dependencies={dependencies} />);

    return { dependencies, MockAddCreditsSheet, mockReplace };
  }
});
