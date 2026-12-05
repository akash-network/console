import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";

import type { CustomerService } from "@src/billing/services/customer/customer.service";
import { JOB_NAME } from "@src/core";
import { SyncStripeCustomerEmail, SyncStripeCustomerEmailHandler } from "./sync-stripe-customer-email.handler";

describe(SyncStripeCustomerEmailHandler.name, () => {
  it("accepts the sync job under its queue name", () => {
    const { handler } = setup();
    const job = new SyncStripeCustomerEmail({ userId: "user_1" });

    expect(handler.accepts).toBe(SyncStripeCustomerEmail);
    expect(job).toMatchObject({ name: "SyncStripeCustomerEmail", version: 1, data: { userId: "user_1" } });
    expect(SyncStripeCustomerEmail[JOB_NAME]).toBe("SyncStripeCustomerEmail");
  });

  it("runs the syncs of one team or one user one at a time", () => {
    const { handler } = setup();

    expect(handler.groupConcurrency).toBe(1);
    expect(new SyncStripeCustomerEmail({ organizationId: "org_1" }).group).toBe("org_1");
    expect(new SyncStripeCustomerEmail({ userId: "user_1" }).group).toBe("user_1");
  });

  it("asks for no permission", () => {
    const { handler } = setup();

    expect(handler.requiresPermission()).toEqual([]);
  });

  it("syncs the customer of the team the job names", async () => {
    const { handler, customerService } = setup();

    await handler.handle({ organizationId: "org_1", version: 1 });

    expect(customerService.syncTeamEmail).toHaveBeenCalledWith("org_1");
    expect(customerService.syncUserEmail).not.toHaveBeenCalled();
  });

  it("syncs the customer of the user the job names", async () => {
    const { handler, customerService } = setup();

    await handler.handle({ userId: "user_1", version: 1 });

    expect(customerService.syncUserEmail).toHaveBeenCalledWith("user_1");
    expect(customerService.syncTeamEmail).not.toHaveBeenCalled();
  });

  function setup() {
    const customerService = mock<CustomerService>();
    const handler = new SyncStripeCustomerEmailHandler(customerService);

    return { handler, customerService };
  }
});
