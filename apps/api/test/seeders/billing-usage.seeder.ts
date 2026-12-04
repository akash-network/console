import { faker } from "@faker-js/faker";

import type { BillingUsageRawResult } from "@src/billing/repositories/usage/usage.repository";

export function createBillingUsage({
  date = faker.date.recent().toISOString().split("T")[0],
  activeDeployments = faker.number.int({ min: 0, max: 10 }),
  dailyAktSpent = faker.number.float({ min: 0, max: 100, multipleOf: 0.01 }),
  totalAktSpent = faker.number.float({ min: 0, max: 1000, multipleOf: 0.01 }),
  dailyUsdcSpent = faker.number.float({ min: 0, max: 100, multipleOf: 0.01 }),
  totalUsdcSpent = faker.number.float({ min: 0, max: 1000, multipleOf: 0.01 }),
  dailyActSpent = dailyUsdcSpent,
  totalActSpent = totalUsdcSpent,
  dailyUsdSpent = faker.number.float({ min: 0, max: 100, multipleOf: 0.01 }),
  totalUsdSpent = faker.number.float({ min: 0, max: 1000, multipleOf: 0.01 })
}: Partial<BillingUsageRawResult> = {}): BillingUsageRawResult {
  return {
    date,
    activeDeployments,
    dailyAktSpent,
    totalAktSpent,
    dailyUsdcSpent,
    totalUsdcSpent,
    dailyActSpent,
    totalActSpent,
    dailyUsdSpent,
    totalUsdSpent
  };
}
