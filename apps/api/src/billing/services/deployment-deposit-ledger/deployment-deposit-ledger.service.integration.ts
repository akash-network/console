import { MsgAccountDeposit, Scope } from "@akashnetwork/chain-sdk/private-types/akash.v1";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { container } from "tsyringe";

import type { ApiPgDatabase } from "@src/core";
import { JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import { ProjectBudgetAlertHandler } from "@src/organization/services/project-budget-alert/project-budget-alert.handler";
import { ReconcileDeploymentDeposit, ReconcileDeploymentDepositHandler } from "../reconcile-deployment-deposit/reconcile-deployment-deposit.handler";
import { DeploymentDepositLedgerService } from "./deployment-deposit-ledger.service";

import { findDeploymentDepositsOf, seedDeploymentDeposit } from "@test/seeders/db/deployment-deposit.seeder";
import { seedDeploymentSetting } from "@test/seeders/db/deployment-setting.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { findJobRows, useJobWorkers } from "@test/services/job-queue-harness";
import { holdTransaction, waitForLockWait } from "@test/services/lock-wait";

const jobQueue = useJobWorkers(() => [container.resolve(ProjectBudgetAlertHandler), container.resolve(ReconcileDeploymentDepositHandler)]);

describe(DeploymentDepositLedgerService.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refuses a job's top-up from a team organization's wallet once its project's budget is spent and stops top-ups, with every flag off", async () => {
    const { ledger, wallet, topUp, organization } = await setup({ stopTopUps: true });

    await expect(ledger.recordPending(wallet.id, [topUp])).rejects.toMatchObject({ status: 403, errorCode: "project_budget_exceeded" });

    expect((await findDeploymentDepositsOf(organization.id)).map(({ kind }) => kind)).toEqual(["deployment_create"]);
  });

  it("records a job's top-up from a team organization's wallet past its project's budget when the budget lets top-ups through", async () => {
    const { ledger, wallet, topUp, organization, dseq } = await setup({ stopTopUps: false });

    const { recorded } = await ledger.recordPending(wallet.id, [topUp]);

    expect(await findDeploymentDepositsOf(organization.id)).toContainEqual(
      expect.objectContaining({ kind: "top_up", dseq, status: "pending", amountCents: 10 })
    );
    expect(
      await findJobRows(ReconcileDeploymentDeposit[JOB_NAME], { singletonKey: `${ReconcileDeploymentDeposit[JOB_NAME]}.unsettled.${recorded[0].id}` })
    ).toEqual([expect.objectContaining({ data: expect.objectContaining({ depositIds: recorded.map(({ id }) => id) }) })]);
  });

  it("holds a top-up behind a deletion that has locked its organization, then refuses it once the deletion commits", async () => {
    const { ledger, wallet, topUp, organization, dseq } = await setup({ stopTopUps: false });
    const organizations = container.resolve(OrganizationRepository);
    const deletion = holdTransaction(async () => {
      await organizations.findOneByAndLock({ id: organization.id });
      await organizations.updateById(organization.id, { deletedAt: new Date() });
    });
    await deletion.held;

    const recording = ledger.recordPending(wallet.id, [topUp]);
    await waitForLockWait('insert into "deployment_deposits"%');
    deletion.release();
    await deletion.committed;

    await expect(recording).rejects.toMatchObject({ status: 403, errorCode: "organization_forbidden" });
    expect(await findDeploymentDepositsOf(organization.id)).not.toContainEqual(expect.objectContaining({ dseq, kind: "top_up" }));
  });

  async function setup(input: { stopTopUps: boolean }) {
    await jobQueue();
    vi.spyOn(container.resolve(FeatureFlagsService), "isEnabled").mockReturnValue(false);
    const { organization, project } = await seedOrganizationWithOwner();
    const { wallet, address } = await seedUserWithWallet({ organizationId: organization.id });
    const setting = await seedDeploymentSetting({ userId: wallet.userId, organizationId: organization.id, projectId: project.id });
    await container
      .resolve<ApiPgDatabase>(POSTGRES_DB)
      .insert(resolveTable("ProjectBudgets"))
      .values({ organizationId: organization.id, projectId: project.id, monthlyAmountCents: 1000, stopTopUps: input.stopTopUps });
    await seedDeploymentDeposit({ organizationId: organization.id, projectId: project.id, kind: "deployment_create", amountCents: 1000, status: "confirmed" });

    const topUp: EncodeObject = {
      typeUrl: `/${MsgAccountDeposit.$type}`,
      value: MsgAccountDeposit.fromPartial({
        signer: address,
        id: { scope: Scope.deployment, xid: `${address}/${setting.dseq}` },
        deposit: { amount: { denom: "uact", amount: "100000" } }
      })
    };

    return { ledger: container.resolve(DeploymentDepositLedgerService), wallet, topUp, organization, dseq: setting.dseq };
  }
});
