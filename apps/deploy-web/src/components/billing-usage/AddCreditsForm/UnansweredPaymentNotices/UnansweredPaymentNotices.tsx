import { Alert, AlertDescription, Button } from "@akashnetwork/ui/components";

import type { EarlierPayment } from "../useEarlierPayment/useEarlierPayment";

export type UnansweredStage = "setup_unanswered" | "charge_unanswered";

const SLOW_PAYMENT_MESSAGES: Record<UnansweredStage, string> = {
  setup_unanswered:
    "We're still waiting for your payment method to be confirmed. If Link or your bank asked you for a code, enter it to continue. You haven't been charged.",
  charge_unanswered: "Your payment is taking longer than usual. If you stop waiting, we'll keep checking whether it went through."
};

export function SlowPaymentNotice({ stage, onStopWaiting }: { stage: UnansweredStage; onStopWaiting: () => void }) {
  return (
    <Alert variant="warning">
      <AlertDescription>{SLOW_PAYMENT_MESSAGES[stage]}</AlertDescription>
      <Button type="button" variant="outline" onClick={onStopWaiting} className="mt-2">
        Stop waiting
      </Button>
    </Alert>
  );
}

const UNCERTAIN_OUTCOMES = new Set<EarlierPayment["outcome"]>(["pending", "not_recorded", "unknown"]);

export function EarlierPaymentNotice({ amount, outcome }: EarlierPayment) {
  return (
    <Alert role="status" aria-label="Earlier payment" variant={UNCERTAIN_OUTCOMES.has(outcome) ? "warning" : "default"}>
      <AlertDescription>{describeEarlierPayment(amount, outcome)}</AlertDescription>
    </Alert>
  );
}

function describeEarlierPayment(amount: number, outcome: EarlierPayment["outcome"]): string {
  const payment = `Your last $${amount} payment`;
  if (outcome === "checking") return `Checking whether your last $${amount} payment went through…`;
  if (outcome === "paid") return `${payment} went through. You don't need to pay again.`;
  if (outcome === "not_charged" || outcome === "unfinished") return `${payment} wasn't completed. You weren't charged.`;
  if (outcome === "refunded") return `${payment} went through and was refunded.`;
  if (outcome === "not_recorded")
    return `We have no record of your last $${amount} payment. If you try the same amount and payment method again, you won't be charged twice.`;
  if (outcome === "unknown") return `We couldn't tell whether your last $${amount} payment went through. Check your balance before you pay again.`;
  return `${payment} is still being checked. Wait for the result before you pay another way. Retrying the same amount and payment method won't charge you twice.`;
}
