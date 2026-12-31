import { describe, expect, it, vi } from "vitest";

import type { EarlierPayment } from "../useEarlierPayment/useEarlierPayment";
import { EarlierPaymentNotice, SlowPaymentNotice } from "./UnansweredPaymentNotices";

import { fireEvent, render, screen } from "@testing-library/react";

describe(SlowPaymentNotice.name, () => {
  it("says nothing was charged while the payment method is still being confirmed", () => {
    render(<SlowPaymentNotice stage="setup_unanswered" onStopWaiting={vi.fn()} />);

    expect(screen.getByRole("alert")).toHaveTextContent(/waiting for your payment method to be confirmed.*You haven't been charged\./);
  });

  it("promises to keep checking a charge the user stops waiting for", () => {
    const onStopWaiting = vi.fn();
    render(<SlowPaymentNotice stage="charge_unanswered" onStopWaiting={onStopWaiting} />);

    expect(screen.getByRole("alert")).toHaveTextContent("If you stop waiting, we'll keep checking whether it went through.");
    fireEvent.click(screen.getByRole("button", { name: "Stop waiting" }));
    expect(onStopWaiting).toHaveBeenCalledOnce();
  });
});

describe(EarlierPaymentNotice.name, () => {
  it.each<[EarlierPayment["outcome"], string]>([
    ["checking", "Checking whether your last $20 payment went through…"],
    ["paid", "Your last $20 payment went through. You don't need to pay again."],
    ["not_charged", "Your last $20 payment wasn't completed. You weren't charged."],
    ["unfinished", "Your last $20 payment wasn't completed. You weren't charged."],
    ["refunded", "Your last $20 payment went through and was refunded."],
    ["not_recorded", "We have no record of your last $20 payment. If you try the same amount and payment method again, you won't be charged twice."],
    ["unknown", "We couldn't tell whether your last $20 payment went through. Check your balance before you pay again."],
    [
      "pending",
      "Your last $20 payment is still being checked. Wait for the result before you pay another way. Retrying the same amount and payment method won't charge you twice."
    ]
  ])("describes a %s payment", (outcome, message) => {
    render(<EarlierPaymentNotice amount={20} outcome={outcome} />);

    expect(screen.getByRole("status", { name: "Earlier payment" })).toHaveTextContent(message);
  });
});
