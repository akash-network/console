import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it, onTestFinished, vi } from "bun:test";

import type { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { envSchema } from "@src/git-deployment/config/env.config";
import type { OrganizationContext } from "@src/organization/types/organization-context";
import type { UserOutput } from "@src/user/repositories";
import { GithubSharedTokenBudget } from "./github-shared-token-budget.service";

import { createOrganizationContext } from "@test/seeders/organization-context.seeder";
import { createUser } from "@test/seeders/user.seeder";

const HOUR_SECONDS = 3600;
const BUDGET_EXCEEDED = { status: 429, errorCode: "github_budget_exceeded" };

describe(GithubSharedTokenBudget.name, () => {
  it("lets a user spend up to their hourly limit and refuses the next request", () => {
    const { budget, actAs } = setup({ userLimit: 3, organizationLimit: 100 });
    actAs({ user: createUser(), organization: createOrganizationContext() });

    chargeTimes(budget, 3);

    expect(() => budget.charge()).toThrow(expect.objectContaining({ ...BUDGET_EXCEEDED, headers: { "Retry-After": String(HOUR_SECONDS) } }));
  });

  it("tells how long until the spent hour ends", () => {
    const { budget, actAs, advanceBy } = setup({ userLimit: 1, organizationLimit: 100 });
    actAs({ user: createUser() });
    budget.charge();

    advanceBy(20 * 60 * 1000 + 500);

    expect(() => budget.charge()).toThrow(expect.objectContaining({ headers: { "Retry-After": String(40 * 60) } }));
  });

  it("opens a new hour once the spent one ends", () => {
    const { budget, actAs, advanceBy } = setup({ userLimit: 1, organizationLimit: 100 });
    actAs({ user: createUser() });
    budget.charge();

    advanceBy(HOUR_SECONDS * 1000);

    expect(() => budget.charge()).not.toThrow();
    expect(() => budget.charge()).toThrow(expect.objectContaining(BUDGET_EXCEEDED));
  });

  it("keeps each user's spend apart", () => {
    const { budget, actAs } = setup({ userLimit: 1, organizationLimit: 100 });
    const organization = createOrganizationContext();
    actAs({ user: createUser(), organization });
    budget.charge();

    actAs({ user: createUser(), organization });

    expect(() => budget.charge()).not.toThrow();
  });

  it("refuses every member of an organization that spent its hourly limit", () => {
    const { budget, actAs } = setup({ userLimit: 100, organizationLimit: 2 });
    const organization = createOrganizationContext();
    actAs({ user: createUser(), organization });
    chargeTimes(budget, 2);

    actAs({ user: createUser(), organization });

    expect(() => budget.charge()).toThrow(expect.objectContaining(BUDGET_EXCEEDED));
  });

  it("charges nothing for a refused request", () => {
    const { budget, actAs } = setup({ userLimit: 1, organizationLimit: 2 });
    const organization = createOrganizationContext();
    actAs({ user: createUser(), organization });
    budget.charge();
    expect(() => budget.charge()).toThrow(expect.objectContaining(BUDGET_EXCEEDED));

    actAs({ user: createUser(), organization });

    expect(() => budget.charge()).not.toThrow();
  });

  it("waits for the later of the spent hours when the user and organization are both spent", () => {
    const { budget, actAs, advanceBy } = setup({ userLimit: 1, organizationLimit: 2 });
    const organization = createOrganizationContext();
    const user = createUser();
    actAs({ user: createUser(), organization });
    budget.charge();
    advanceBy(10 * 60 * 1000);
    actAs({ user, organization });
    budget.charge();

    expect(() => budget.charge()).toThrow(expect.objectContaining({ headers: { "Retry-After": String(HOUR_SECONDS) } }));
  });

  it("counts only the organization for a request with no user, such as a job", () => {
    const { budget, actAs } = setup({ userLimit: 1, organizationLimit: 2 });
    actAs({ organization: createOrganizationContext() });

    chargeTimes(budget, 2);

    expect(() => budget.charge()).toThrow(expect.objectContaining(BUDGET_EXCEEDED));
  });

  it("keeps each organization's spend apart", () => {
    const { budget, actAs } = setup({ userLimit: 100, organizationLimit: 1 });
    const user = createUser();
    actAs({ user, organization: createOrganizationContext() });
    budget.charge();

    actAs({ user, organization: createOrganizationContext() });

    expect(() => budget.charge()).not.toThrow();
  });

  it("counts only the user for a request made outside any organization", () => {
    const { budget, actAs } = setup({ userLimit: 1, organizationLimit: 1 });
    actAs({ user: createUser() });
    budget.charge();

    actAs({ user: createUser() });

    expect(() => budget.charge()).not.toThrow();
  });

  it("never refuses a request made outside any request context", () => {
    const { budget, actAs } = setup({ userLimit: 1, organizationLimit: 1, hasContext: false });
    actAs({ user: createUser(), organization: createOrganizationContext() });

    expect(() => chargeTimes(budget, 3)).not.toThrow();
  });

  it("uses the configured defaults of 300 requests per user and 1000 per organization", () => {
    const { budget, actAs } = setup({});
    const organization = createOrganizationContext();
    actAs({ user: createUser(), organization });
    chargeTimes(budget, 300);
    expect(() => budget.charge()).toThrow(expect.objectContaining(BUDGET_EXCEEDED));

    actAs({ organization });
    chargeTimes(budget, 700);

    expect(() => budget.charge()).toThrow(expect.objectContaining(BUDGET_EXCEEDED));
  });

  function chargeTimes(budget: GithubSharedTokenBudget, times: number) {
    for (let charged = 0; charged < times; charged++) budget.charge();
  }

  function setup(input: { userLimit?: number; organizationLimit?: number; hasContext?: boolean }) {
    const config = envSchema.parse({
      GIT_DEPLOYMENTS_GITHUB_PAT_USER_REQUESTS_PER_HOUR: input.userLimit?.toString(),
      GIT_DEPLOYMENTS_GITHUB_PAT_ORGANIZATION_REQUESTS_PER_HOUR: input.organizationLimit?.toString()
    });
    const context: { user?: UserOutput; organization?: OrganizationContext } = {};
    const executionContextService = mock<ExecutionContextService>();
    executionContextService.hasContext.mockReturnValue(input.hasContext ?? true);
    executionContextService.get.calledWith("CURRENT_USER").mockImplementation((() => context.user) as never);
    executionContextService.get.calledWith("ORGANIZATION_CONTEXT").mockImplementation((() => context.organization) as never);
    let now = faker.date.recent().getTime();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    onTestFinished(() => clock.mockRestore());
    const budget = new GithubSharedTokenBudget(config, executionContextService);
    const actAs = (principal: { user?: UserOutput; organization?: OrganizationContext }) => {
      context.user = principal.user;
      context.organization = principal.organization;
    };
    const advanceBy = (ms: number) => {
      now += ms;
    };

    return { budget, actAs, advanceBy, executionContextService };
  }
});
