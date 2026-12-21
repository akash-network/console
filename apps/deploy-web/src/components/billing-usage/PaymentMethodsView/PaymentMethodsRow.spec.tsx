import React from "react";
import type { PaymentMethod } from "@akashnetwork/http-sdk";
import { describe, expect, it, vi } from "bun:test";

import { PaymentMethodsRow } from "./PaymentMethodsRow";

import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMockLinkPaymentMethod, createMockPaymentMethod } from "@tests/seeders/payment";

// Mock implementations for dependencies
const MockCardBrandMark = ({ brand }: { brand?: string | null }) => <span data-testid="card-brand-mark">{brand}</span>;

let isDropdownOpen = false;

const MockDropdownMenu = ({ children, modal: _modal, open }: any) => {
  isDropdownOpen = open;
  return <div data-testid="dropdown-menu">{children}</div>;
};

const MockDropdownMenuTrigger = ({ children, asChild: _asChild }: any) => <div data-testid="dropdown-trigger">{children}</div>;

const MockDropdownMenuContent = ({ children, align: _align, onMouseLeave, onClick }: any) => {
  if (!isDropdownOpen) return null;
  return (
    <div data-testid="dropdown-content" onMouseLeave={onMouseLeave} onClick={onClick}>
      {children}
    </div>
  );
};

const MockButton = ({ children, onClick, size: _size, variant: _variant, className, disabled }: any) => (
  <button onClick={onClick} className={className} disabled={disabled}>
    {children}
  </button>
);

const MockClickAwayListener = ({ children, onClickAway }: any) => {
  React.useEffect(() => {
    const handleClickAway = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (!target.closest('[data-testid="click-away-listener"]')) {
        onClickAway();
      }
    };

    document.addEventListener("click", handleClickAway);
    return () => document.removeEventListener("click", handleClickAway);
  }, [onClickAway]);

  return <div data-testid="click-away-listener">{children}</div>;
};

const MockCustomDropdownLinkItem = React.forwardRef(({ children, onClick, icon, className, ...rest }: any, ref: any) => (
  <button data-testid="dropdown-item" onClick={onClick} className={className} ref={ref} {...rest}>
    {icon && <span>{icon}</span>}
    {children}
  </button>
));

const mockDependencies: any = {
  CardBrandMark: MockCardBrandMark,
  DropdownMenu: MockDropdownMenu,
  DropdownMenuTrigger: MockDropdownMenuTrigger,
  Button: MockButton,
  DropdownMenuContent: MockDropdownMenuContent,
  ClickAwayListener: MockClickAwayListener,
  CustomDropdownLinkItem: MockCustomDropdownLinkItem
};

describe(PaymentMethodsRow.name, () => {
  describe("Rendering", () => {
    it("renders payment method with card details", () => {
      setup({
        paymentMethod: createMockPaymentMethod({
          card: {
            brand: "visa",
            last4: "4242",
            funding: "credit",
            exp_month: 12,
            exp_year: 2025
          }
        })
      });

      expect(screen.getByText(/Visa credit \*\*\*\* 4242/)).toBeInTheDocument();
      expect(screen.getByText(/Valid until/)).toBeInTheDocument();
      expect(screen.getByText(/12\/2025/)).toBeInTheDocument();
    });

    it("capitalizes card brand", () => {
      setup({
        paymentMethod: createMockPaymentMethod({
          card: {
            brand: "mastercard",
            last4: "1234",
            funding: "debit",
            exp_month: 6,
            exp_year: 2026
          }
        })
      });

      expect(screen.getByText(/Mastercard debit \*\*\*\* 1234/)).toBeInTheDocument();
    });

    it("pads single-digit month with zero", () => {
      setup({
        paymentMethod: createMockPaymentMethod({
          card: {
            brand: "visa",
            last4: "4242",
            funding: "credit",
            exp_month: 3,
            exp_year: 2027
          }
        })
      });

      expect(screen.getByText(/03\/2027/)).toBeInTheDocument();
    });

    it("displays default badge when payment method is default", () => {
      setup({
        paymentMethod: createMockPaymentMethod({
          isDefault: true
        })
      });

      expect(screen.getByText("Default")).toBeInTheDocument();
    });

    it("does not display default badge when payment method is not default", () => {
      setup({
        paymentMethod: createMockPaymentMethod({
          isDefault: false
        })
      });

      expect(screen.queryByText("Default")).not.toBeInTheDocument();
    });

    it("renders dropdown menu button when payment method is not default", () => {
      setup({
        paymentMethod: createMockPaymentMethod({
          isDefault: false
        })
      });

      const button = screen.getByRole("button");
      expect(button).toBeInTheDocument();
    });

    it("renders dropdown menu button for default payment method", () => {
      setup({
        paymentMethod: createMockPaymentMethod({
          isDefault: true
        })
      });

      expect(screen.getByRole("button")).toBeInTheDocument();
    });

    it("disables the actions trigger when isDisabled is set", () => {
      setup({ paymentMethod: createMockPaymentMethod({ isDefault: false }), isDisabled: true });

      expect(screen.getByRole("button")).toBeDisabled();
    });

    it("renders no actions trigger for a read-only payment method", () => {
      setup({
        paymentMethod: createMockPaymentMethod({ isDefault: false, card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2030, funding: "credit" } }),
        isReadOnly: true
      });

      expect(screen.getByText(/\*\*\*\* 4242/)).toBeInTheDocument();
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
    });
  });

  describe("Dropdown Menu Interactions", () => {
    it("opens dropdown menu when button is clicked", async () => {
      const user = userEvent.setup();
      setup({
        paymentMethod: createMockPaymentMethod({
          isDefault: false
        })
      });

      const button = screen.getByRole("button");
      await user.click(button);

      await vi.waitFor(() => {
        expect(screen.getByText("Set as default")).toBeInTheDocument();
        expect(screen.getByText("Remove")).toBeInTheDocument();
      });
    });

    it("shows both 'Set as default' and 'Remove' options when payment method is not default", async () => {
      const user = userEvent.setup();
      setup({
        paymentMethod: createMockPaymentMethod({
          isDefault: false
        })
      });

      const button = screen.getByRole("button");
      await user.click(button);

      await vi.waitFor(() => {
        expect(screen.getByText("Set as default")).toBeInTheDocument();
        expect(screen.getByText("Remove")).toBeInTheDocument();
      });
    });

    it("shows only 'Remove' for default payment method", async () => {
      const user = userEvent.setup();
      setup({
        paymentMethod: createMockPaymentMethod({ isDefault: true })
      });

      const button = screen.getByRole("button");
      await user.click(button);

      await vi.waitFor(() => {
        expect(screen.queryByText("Set as default")).not.toBeInTheDocument();
        expect(screen.getByText("Remove")).toBeInTheDocument();
      });
    });

    it("shows 'Set as default' for a sole non-default payment method", async () => {
      const user = userEvent.setup();
      const { mockOnSetPaymentMethodAsDefault } = setup({
        paymentMethod: createMockPaymentMethod({ id: "pm_sole", isDefault: false })
      });

      const button = screen.getByRole("button");
      await user.click(button);

      await vi.waitFor(() => {
        expect(screen.getByText("Set as default")).toBeInTheDocument();
      });

      await user.click(screen.getByText("Set as default"));

      expect(mockOnSetPaymentMethodAsDefault).toHaveBeenCalledWith("pm_sole");
    });

    it("calls onRemovePaymentMethod for the default payment method", async () => {
      const user = userEvent.setup();
      const { mockOnRemovePaymentMethod } = setup({
        paymentMethod: createMockPaymentMethod({ id: "pm_default", isDefault: true })
      });

      const button = screen.getByRole("button");
      await user.click(button);

      await vi.waitFor(() => {
        expect(screen.getByText("Remove")).toBeInTheDocument();
      });

      await user.click(screen.getByText("Remove"));

      expect(mockOnRemovePaymentMethod).toHaveBeenCalledWith("pm_default");
    });
  });

  describe("Callback Functions", () => {
    it("calls onSetPaymentMethodAsDefault with correct id when 'Set as default' is clicked", async () => {
      const user = userEvent.setup();
      const { mockOnSetPaymentMethodAsDefault } = setup({
        paymentMethod: createMockPaymentMethod({
          id: "pm_test123",
          isDefault: false
        })
      });

      const button = screen.getByRole("button");
      await user.click(button);

      await vi.waitFor(() => {
        expect(screen.getByText("Set as default")).toBeInTheDocument();
      });

      const setDefaultButton = screen.getByText("Set as default");
      await user.click(setDefaultButton);

      expect(mockOnSetPaymentMethodAsDefault).toHaveBeenCalledWith("pm_test123");
      expect(mockOnSetPaymentMethodAsDefault).toHaveBeenCalledTimes(1);
    });

    it("calls onRemovePaymentMethod with correct id when 'Remove' is clicked", async () => {
      const user = userEvent.setup();
      const { mockOnRemovePaymentMethod } = setup({
        paymentMethod: createMockPaymentMethod({
          id: "pm_test456",
          isDefault: false
        })
      });

      const button = screen.getByRole("button");
      await user.click(button);

      await vi.waitFor(() => {
        expect(screen.getByText("Remove")).toBeInTheDocument();
      });

      const removeButton = screen.getByText("Remove");
      await user.click(removeButton);

      expect(mockOnRemovePaymentMethod).toHaveBeenCalledWith("pm_test456");
      expect(mockOnRemovePaymentMethod).toHaveBeenCalledTimes(1);
    });

    it("closes menu after clicking 'Set as default'", async () => {
      const user = userEvent.setup();
      const { mockOnSetPaymentMethodAsDefault } = setup({
        paymentMethod: createMockPaymentMethod({
          isDefault: false
        })
      });

      const button = screen.getByRole("button");
      await user.click(button);

      await vi.waitFor(() => {
        expect(screen.getByText("Set as default")).toBeInTheDocument();
      });

      const setDefaultButton = screen.getByText("Set as default");
      await user.click(setDefaultButton);

      expect(mockOnSetPaymentMethodAsDefault).toHaveBeenCalled();
    });

    it("closes menu after clicking 'Remove'", async () => {
      const user = userEvent.setup();
      const { mockOnRemovePaymentMethod } = setup({
        paymentMethod: createMockPaymentMethod({
          isDefault: false
        })
      });

      const button = screen.getByRole("button");
      await user.click(button);

      await vi.waitFor(() => {
        expect(screen.getByText("Remove")).toBeInTheDocument();
      });

      const removeButton = screen.getByText("Remove");
      await user.click(removeButton);

      expect(mockOnRemovePaymentMethod).toHaveBeenCalled();
    });
  });

  describe("Edge Cases", () => {
    it("handles missing card brand gracefully", () => {
      setup({
        paymentMethod: createMockPaymentMethod({
          card: {
            brand: undefined,
            last4: "4242",
            funding: "credit",
            exp_month: 12,
            exp_year: 2025
          }
        })
      });

      expect(screen.getByText(/credit \*\*\*\* 4242/)).toBeInTheDocument();
    });

    it("handles payment method without card object", () => {
      const paymentMethod: PaymentMethod = {
        id: "pm_test",
        type: "card",
        created: Date.now(),
        validated: true,
        isDefault: false
      };

      setup({ paymentMethod });

      // Component should still render without crashing
      expect(screen.getByText("Card")).toBeInTheDocument();
      expect(screen.queryByText(/Valid until/)).not.toBeInTheDocument();
    });

    it("handles two-digit month without padding", () => {
      setup({
        paymentMethod: createMockPaymentMethod({
          card: {
            brand: "visa",
            last4: "4242",
            funding: "credit",
            exp_month: 12,
            exp_year: 2025
          }
        })
      });

      expect(screen.getByText(/12\/2025/)).toBeInTheDocument();
    });

    it("renders Link payment method without card details", () => {
      setup({
        paymentMethod: createMockLinkPaymentMethod({ link: undefined })
      });

      expect(screen.getByText("Link")).toBeInTheDocument();
      expect(screen.queryByText(/Valid until/)).not.toBeInTheDocument();
    });

    it("renders Link payment method with email", () => {
      setup({
        paymentMethod: createMockLinkPaymentMethod({ link: { email: "email@example.com" } })
      });

      expect(screen.getByText(/Link \(email@example\.com\)/)).toBeInTheDocument();
      expect(screen.queryByText(/Valid until/)).not.toBeInTheDocument();
    });

    it("marks a card with its brand", () => {
      setup({ paymentMethod: createMockPaymentMethod({ card: { brand: "visa", last4: "4242", funding: "credit", exp_month: 1, exp_year: 2030 } }) });

      expect(screen.getByTestId("card-brand-mark")).toHaveTextContent("visa");
    });

    it("marks a Link payment method with its type", () => {
      setup({ paymentMethod: createMockLinkPaymentMethod({ link: undefined }) });

      expect(screen.getByTestId("card-brand-mark")).toHaveTextContent("link");
    });
  });

  describe("Menu State Management", () => {
    it("menu starts closed by default", () => {
      setup({
        paymentMethod: createMockPaymentMethod({
          isDefault: false
        })
      });

      expect(screen.queryByText("Set as default")).not.toBeInTheDocument();
      expect(screen.queryByText("Remove")).not.toBeInTheDocument();
    });

    it("closes menu when clicking away", async () => {
      const user = userEvent.setup();

      render(
        <div>
          <PaymentMethodsRow
            paymentMethod={createMockPaymentMethod({
              isDefault: false
            })}
            onSetPaymentMethodAsDefault={vi.fn()}
            onRemovePaymentMethod={vi.fn()}
            dependencies={mockDependencies}
          />
          <div data-testid="outside">Outside element</div>
        </div>
      );

      const button = screen.getByRole("button");
      await user.click(button);

      await vi.waitFor(() => {
        expect(screen.getByText("Set as default")).toBeInTheDocument();
      });

      const outsideElement = screen.getByTestId("outside");
      fireEvent.click(outsideElement);

      await vi.waitFor(() => {
        expect(screen.queryByText("Set as default")).not.toBeInTheDocument();
      });
    });
  });
});

function setup(
  input: {
    paymentMethod?: PaymentMethod;
    onSetPaymentMethodAsDefault?: ReturnType<typeof vi.fn>;
    onRemovePaymentMethod?: ReturnType<typeof vi.fn>;
    isDisabled?: boolean;
    isReadOnly?: boolean;
    dependencies?: typeof mockDependencies;
  } = {}
) {
  const defaultProps = {
    paymentMethod: createMockPaymentMethod(),
    onSetPaymentMethodAsDefault: vi.fn(),
    onRemovePaymentMethod: vi.fn(),
    dependencies: mockDependencies
  };

  const mockOnSetPaymentMethodAsDefault = input.onSetPaymentMethodAsDefault || vi.fn();
  const mockOnRemovePaymentMethod = input.onRemovePaymentMethod || vi.fn();

  const props = {
    ...defaultProps,
    ...input,
    onSetPaymentMethodAsDefault: mockOnSetPaymentMethodAsDefault,
    onRemovePaymentMethod: mockOnRemovePaymentMethod
  };

  const renderResult = render(<PaymentMethodsRow {...props} />);

  return {
    ...renderResult,
    mockOnSetPaymentMethodAsDefault,
    mockOnRemovePaymentMethod
  };
}
