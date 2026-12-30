import { mock } from "vitest-mock-extended";

import type { AllowanceHoldService } from "@src/billing/services/allowance-hold/allowance-hold.service";

export function mockAllowanceHoldService(input: { settledAt?: Date } = {}) {
  const allowanceHoldService = mock<AllowanceHoldService>();
  allowanceHoldService.whileDepositing.mockImplementation(async (_walletId, deposit) => await deposit());
  allowanceHoldService.whileGranting.mockImplementation(async (_walletId, grant) => await grant(input.settledAt));

  return allowanceHoldService;
}
