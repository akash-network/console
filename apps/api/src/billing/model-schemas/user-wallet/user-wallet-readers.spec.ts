import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE_ROOT = path.resolve(__dirname, "../../..");
const USER_WALLETS_TABLE = /\bUserWallets\b|\buser_wallets\b/;

const READERS_CHECKED_FOR_RESERVATION_WALLETS = [
  "affiliate/repositories/referral/referral.repository.ts",
  "billing/model-schemas/user-wallet/user-wallet.schema.ts",
  "billing/model-schemas/wallet-setting/wallet-setting.schema.ts",
  "billing/repositories/reservation/reservation.repository.ts",
  "billing/repositories/user-wallet/user-wallet.repository.ts",
  "deployment/repositories/deployment-setting/deployment-setting.repository.ts",
  "failover/model-schemas/deployment-failover/deployment-failover.schema.ts",
  "feedback/repositories/feedback-theme/feedback-theme.repository.ts",
  "organization/repositories/organization-adoption/organization-adoption.repository.ts",
  "template-marketplace/repositories/template-usage-event/template-usage-event.repository.ts",
  "user/model-schemas/user/user.schema.ts",
  "user/repositories/user/user.repository.ts",
  "workload-abuse/repositories/workload-abuse-detection/workload-abuse-detection.repository.ts",
  "year-recap/repositories/year-recap-audience/year-recap-audience.repository.ts"
];

describe("user_wallets readers", () => {
  it("queries the wallets table only from files checked to keep a reservation's wallet apart from on-demand wallets", () => {
    expect(filesReadingUserWallets()).toEqual(READERS_CHECKED_FOR_RESERVATION_WALLETS);
  });

  function filesReadingUserWallets() {
    return readdirSync(SOURCE_ROOT, { recursive: true, encoding: "utf8" })
      .filter(file => file.endsWith(".ts") && !file.endsWith(".spec.ts") && !file.endsWith(".integration.ts"))
      .filter(file => USER_WALLETS_TABLE.test(readFileSync(path.join(SOURCE_ROOT, file), "utf8")))
      .map(file => file.split(path.sep).join("/"))
      .sort();
  }
});
