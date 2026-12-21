import { mock } from "@akashnetwork/dev-config/test/mock";
import { createMongoAbility } from "@casl/ability";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";

import { organizationRules } from "@src/auth/services/ability/ability-rules";
import type { AuthService } from "@src/auth/services/auth.service";
import type { DeploymentDepositRepository } from "@src/billing/repositories/deployment-deposit/deployment-deposit.repository";
import type { DeploymentSpendRepository } from "@src/billing/repositories/deployment-spend/deployment-spend.repository";
import type { UserWalletRepository } from "@src/billing/repositories/user-wallet/user-wallet.repository";
import type { TxManagerService } from "@src/billing/services/tx-manager/tx-manager.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import { GpuFormattingService } from "@src/gpu/services/gpu-formatting/gpu-formatting.service";
import type { OrganizationRole } from "@src/organization/model-schemas/organization-member/organization-member.schema";
import type { ProjectOutput, ProjectRepository } from "@src/organization/repositories/project/project.repository";
import type { OrganizationContext, ProjectScope } from "@src/organization/types/organization-context";
import { ProjectSpendService } from "./project-spend.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { createProject } from "@test/seeders/organization.seeder";
import { createOrganizationContext, createProjectsScope } from "@test/seeders/organization-context.seeder";
import { createUser } from "@test/seeders/user.seeder";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";

const RANGE = { startDate: "2026-10-01", endDate: "2026-10-31" };
const RANGE_START = new Date("2026-10-01T00:00:00.000Z");
const RANGE_END = new Date("2026-11-01T00:00:00.000Z");

describe(ProjectSpendService.name, () => {
  describe("report", () => {
    it("gives an owner every project with its committed and consumed spend, the unassigned remainder and the total", async () => {
      const { service, projects, deploymentDepositRepository, deploymentSpendRepository, deploymentSettingRepository } = setup({ role: "owner" });
      const [defaultProject, staging] = projects;
      deploymentDepositRepository.sumCommittedByProject.mockResolvedValue([
        { projectId: defaultProject.id, amountCents: 1000 },
        { projectId: null, amountCents: 300 }
      ]);
      deploymentSpendRepository.findDeposits.mockResolvedValue([
        { owner: "a", dseq: "2", kind: "deployment_create", txHash: null, depositedMicroUsd: "5004999" }
      ]);
      deploymentSpendRepository.findConsumedByDeployment.mockResolvedValue([
        { owner: "a", dseq: "1", settledMicroUsd: "2000000", accruedMicroUsd: "15000" },
        { owner: "a", dseq: "2", settledMicroUsd: "1000000", accruedMicroUsd: "0" },
        { owner: "a", dseq: "3", settledMicroUsd: "40000", accruedMicroUsd: "0" }
      ]);
      deploymentSettingRepository.findProjectIdsInOrganizationByDseqs.mockResolvedValue(
        new Map([
          ["1", defaultProject.id],
          ["2", staging.id]
        ])
      );

      const report = await service.report(RANGE);

      expect(report).toEqual({
        ...RANGE,
        projects: [
          { project: defaultProject, committedCents: 1000, consumedCents: 202, estimatedConsumedCents: 2 },
          { project: staging, committedCents: 500, consumedCents: 100, estimatedConsumedCents: 0 }
        ],
        unassigned: { committedCents: 300, consumedCents: 4, estimatedConsumedCents: 0 },
        total: { committedCents: 1800, consumedCents: 306, estimatedConsumedCents: 2 }
      });
      expect(deploymentSettingRepository.findProjectIdsInOrganizationByDseqs).toHaveBeenCalledWith(expect.any(String), ["2", "1", "2", "3"]);
    });

    it("lists the default project first, then live projects oldest first, and a deleted project only when it has spend", async () => {
      const organizationId = faker.string.uuid();
      const older = createProject({ organizationId, createdAt: new Date("2026-01-01") });
      const newer = createProject({ organizationId, createdAt: new Date("2026-02-01") });
      const defaultProject = createProject({ organizationId, isDefault: true, createdAt: new Date("2026-03-01") });
      const deletedWithSpend = createProject({ organizationId, deletedAt: new Date(), createdAt: new Date("2025-01-01") });
      const deletedWithout = createProject({ organizationId, deletedAt: new Date() });
      const { service, deploymentDepositRepository } = setup({
        role: "admin",
        organizationId,
        projects: [newer, deletedWithSpend, older, deletedWithout, defaultProject]
      });
      deploymentDepositRepository.sumCommittedByProject.mockResolvedValue([{ projectId: deletedWithSpend.id, amountCents: 50 }]);

      const report = await service.report(RANGE);

      expect(report.projects.map(({ project }) => project.id)).toEqual([defaultProject.id, older.id, newer.id, deletedWithSpend.id]);
    });

    it("orders projects created at the same moment by id", async () => {
      const organizationId = faker.string.uuid();
      const createdAt = new Date("2026-01-01");
      const [first, second] = [createProject({ organizationId, createdAt }), createProject({ organizationId, createdAt })].sort((a, b) =>
        a.id.localeCompare(b.id)
      );
      const { service } = setup({ role: "owner", organizationId, projects: [second, first] });

      const report = await service.report(RANGE);

      expect(report.projects.map(({ project }) => project.id)).toEqual([first.id, second.id]);
    });

    it.each<OrganizationRole>(["member", "viewer"])("gives a %s only the projects it was granted, without the organization's figures", async role => {
      const { service, projects, deploymentDepositRepository } = setup({ role, grantedProjectIndexes: [1] });
      deploymentDepositRepository.sumCommittedByProject.mockResolvedValue([
        { projectId: projects[0].id, amountCents: 1000 },
        { projectId: projects[1].id, amountCents: 700 },
        { projectId: null, amountCents: 300 }
      ]);

      const report = await service.report(RANGE);

      expect(report.projects).toEqual([{ project: projects[1], committedCents: 700, consumedCents: 0, estimatedConsumedCents: 0 }]);
      expect(report.unassigned).toBeNull();
      expect(report.total).toBeNull();
    });

    it("gives the billing role every project and the organization's figures", async () => {
      const { service, projects } = setup({ role: "billing" });

      const report = await service.report(RANGE);

      expect(report.projects.map(({ project }) => project.id)).toEqual(projects.map(({ id }) => id));
      expect(report.unassigned).toEqual({ committedCents: 0, consumedCents: 0, estimatedConsumedCents: 0 });
      expect(report.total).toEqual({ committedCents: 0, consumedCents: 0, estimatedConsumedCents: 0 });
    });

    it("keeps an owner narrowed to one project to that project, without the organization's figures", async () => {
      const organizationId = faker.string.uuid();
      const projects = [createProject({ organizationId, isDefault: true }), createProject({ organizationId })];
      const { service } = setup({ role: "owner", organizationId, projects, projectScope: createProjectsScope([projects[1].id]) });

      const report = await service.report(RANGE);

      expect(report.projects.map(({ project }) => project.id)).toEqual([projects[1].id]);
      expect(report.total).toBeNull();
    });

    it("reads no spend for a caller who can see no project and not the organization", async () => {
      const { service, deploymentSpendRepository, deploymentDepositRepository, userWalletRepository } = setup({ role: "member", grantedProjectIndexes: [] });

      const report = await service.report(RANGE);

      expect(report).toEqual({ ...RANGE, projects: [], unassigned: null, total: null });
      expect(userWalletRepository.findOneBy).not.toHaveBeenCalled();
      expect(deploymentDepositRepository.sumCommittedByProject).not.toHaveBeenCalled();
      expect(deploymentSpendRepository.findConsumedByDeployment).not.toHaveBeenCalled();
    });

    it("reads the ledger over the whole range and the chain index only up to the ledger's first record", async () => {
      const firstRecordedAt = new Date("2026-10-12T08:00:00.000Z");
      const { service, organizationId, wallet, deploymentDepositRepository, deploymentSpendRepository } = setup({ role: "owner" });
      deploymentDepositRepository.findFirstRecordedAt.mockResolvedValue(firstRecordedAt);

      await service.report(RANGE);

      expect(deploymentDepositRepository.sumCommittedByProject).toHaveBeenCalledWith(organizationId, { from: RANGE_START, to: RANGE_END });
      expect(deploymentSpendRepository.findDeposits).toHaveBeenCalledWith({ owners: [wallet.address], from: RANGE_START, to: firstRecordedAt });
      expect(deploymentSpendRepository.findConsumedByDeployment).toHaveBeenCalledWith({ owners: [wallet.address], ...RANGE });
    });

    it("leaves to the ledger every deposit it counts, even one the chain index dates before the ledger's first record", async () => {
      const { service, organizationId, projects, deploymentDepositRepository, deploymentSpendRepository, deploymentSettingRepository } = setup({
        role: "owner"
      });
      const [defaultProject] = projects;
      deploymentDepositRepository.findFirstRecordedAt.mockResolvedValue(new Date("2026-10-12T08:00:02.600Z"));
      deploymentDepositRepository.sumCommittedByProject.mockResolvedValue([{ projectId: defaultProject.id, amountCents: 150 }]);
      deploymentSpendRepository.findDeposits.mockResolvedValue([
        { owner: "a", dseq: "1", kind: "deployment_create", txHash: null, depositedMicroUsd: "1000000" },
        { owner: "a", dseq: "1", kind: "top_up", txHash: "H1", depositedMicroUsd: "500000" }
      ]);
      deploymentDepositRepository.findCountedDeposits.mockResolvedValue([
        { owner: "a", dseq: "1", kind: "deployment_create", txHash: "H0" },
        { owner: "a", dseq: "1", kind: "top_up", txHash: "H1" }
      ]);
      deploymentSettingRepository.findProjectIdsInOrganizationByDseqs.mockResolvedValue(new Map([["1", defaultProject.id]]));

      const report = await service.report(RANGE);

      expect(report.projects[0]).toMatchObject({ project: defaultProject, committedCents: 150 });
      expect(report.total?.committedCents).toBe(150);
      expect(deploymentDepositRepository.findCountedDeposits).toHaveBeenCalledWith(organizationId, ["1", "1"]);
    });

    it("reads from the chain index each deposit the ledger does not count", async () => {
      const { service, projects, deploymentDepositRepository, deploymentSpendRepository, deploymentSettingRepository } = setup({ role: "owner" });
      const [, staging] = projects;
      deploymentDepositRepository.findFirstRecordedAt.mockResolvedValue(new Date("2026-10-12T08:00:00.000Z"));
      deploymentSpendRepository.findDeposits.mockResolvedValue([
        { owner: "a", dseq: "1", kind: "top_up", txHash: "H1", depositedMicroUsd: "10000000" },
        { owner: "a", dseq: "1", kind: "top_up", txHash: "H2", depositedMicroUsd: "500000" },
        { owner: "a", dseq: "2", kind: "deployment_create", txHash: null, depositedMicroUsd: "1000000" },
        { owner: "b", dseq: "1", kind: "deployment_create", txHash: null, depositedMicroUsd: "250000" }
      ]);
      deploymentDepositRepository.findCountedDeposits.mockResolvedValue([
        { owner: "a", dseq: "1", kind: "deployment_create", txHash: null },
        { owner: "a", dseq: "1", kind: "top_up", txHash: "H1" },
        { owner: "a", dseq: "2", kind: "top_up", txHash: null }
      ]);
      deploymentSettingRepository.findProjectIdsInOrganizationByDseqs.mockResolvedValue(
        new Map([
          ["1", staging.id],
          ["2", staging.id]
        ])
      );

      const report = await service.report(RANGE);

      expect(report.projects[1]).toMatchObject({ project: staging, committedCents: 175 });
    });

    it.each([
      { case: "has no record yet", firstRecordedAt: undefined },
      { case: "starts after the range", firstRecordedAt: new Date("2026-12-01T00:00:00.000Z") },
      { case: "starts exactly at the range's end", firstRecordedAt: RANGE_END }
    ])("reads the chain index over the whole range when the ledger $case", async ({ firstRecordedAt }) => {
      const { service, wallet, deploymentDepositRepository, deploymentSpendRepository } = setup({ role: "owner" });
      deploymentDepositRepository.findFirstRecordedAt.mockResolvedValue(firstRecordedAt);

      await service.report(RANGE);

      expect(deploymentSpendRepository.findDeposits).toHaveBeenCalledWith({ owners: [wallet.address], from: RANGE_START, to: RANGE_END });
    });

    it("also reads the earlier address of a wallet made before the derivation migration", async () => {
      const wallet = createUserWallet({ createdAt: new Date("2025-06-01"), organizationId: faker.string.uuid() });
      const earlierAddress = createAkashAddress();
      const { service, deploymentSpendRepository, txManagerService } = setup({ role: "owner", wallet });
      txManagerService.getDerivedWalletAddress.mockResolvedValue(earlierAddress);

      await service.report(RANGE);

      expect(txManagerService.getDerivedWalletAddress).toHaveBeenCalledWith(wallet.id, { walletVersion: "v1" });
      expect(deploymentSpendRepository.findConsumedByDeployment).toHaveBeenCalledWith({ owners: [wallet.address, earlierAddress], ...RANGE });
    });

    it("reads one address when the earlier derivation gives the same one", async () => {
      const wallet = createUserWallet({ createdAt: new Date("2025-06-01"), organizationId: faker.string.uuid() });
      const { service, deploymentSpendRepository, txManagerService } = setup({ role: "owner", wallet });
      txManagerService.getDerivedWalletAddress.mockResolvedValue(wallet.address!);

      await service.report(RANGE);

      expect(deploymentSpendRepository.findConsumedByDeployment).toHaveBeenCalledWith({ owners: [wallet.address], ...RANGE });
    });

    it("falls back to the current address when the earlier one cannot be derived", async () => {
      const wallet = createUserWallet({ createdAt: new Date("2025-06-01"), organizationId: faker.string.uuid() });
      const error = new Error("derivation failed");
      const { service, deploymentSpendRepository, txManagerService, logger } = setup({ role: "owner", wallet });
      txManagerService.getDerivedWalletAddress.mockRejectedValue(error);

      await service.report(RANGE);

      expect(deploymentSpendRepository.findConsumedByDeployment).toHaveBeenCalledWith({ owners: [wallet.address], ...RANGE });
      expect(logger.error).toHaveBeenCalledWith({ event: "PROJECT_SPEND_EARLIER_ADDRESS_UNAVAILABLE", walletId: wallet.id, error });
    });

    it("reads the chain index for no address when the organization has no wallet address", async () => {
      const { service, deploymentSpendRepository, userWalletRepository, txManagerService } = setup({ role: "owner" });
      userWalletRepository.findOneBy.mockResolvedValue(createUserWallet({ address: null }));

      await service.report(RANGE);

      expect(txManagerService.getDerivedWalletAddress).not.toHaveBeenCalled();
      expect(deploymentSpendRepository.findConsumedByDeployment).toHaveBeenCalledWith({ owners: [], ...RANGE });
    });

    it("looks the wallet up in the active organization", async () => {
      const { service, organizationId, userWalletRepository } = setup({ role: "owner" });

      await service.report(RANGE);

      expect(userWalletRepository.findOneBy).toHaveBeenCalledWith({ organizationId });
    });

    it("refuses a request that runs in no organization", async () => {
      const { service } = setup({ role: "owner", withoutContext: true });

      await expect(service.report(RANGE)).rejects.toMatchObject({ status: 403 });
    });
  });

  describe("breakdown", () => {
    it("gives an owner each deployment's spend and hours, and each project's spend per day with the unassigned share", async () => {
      const { service, projects, wallet, organizationId, deploymentSpendRepository, deploymentSettingRepository } = setup({ role: "owner" });
      const [defaultProject, staging] = projects;
      deploymentSpendRepository.findDailyConsumption.mockResolvedValue([
        { dseq: "1", date: "2026-10-01", consumedMicroUsd: "1000000", hours: 24 },
        { dseq: "2", date: "2026-10-01", consumedMicroUsd: "2004999", hours: 24 },
        { dseq: "1", date: "2026-10-02", consumedMicroUsd: "500000", hours: 12 },
        { dseq: "3", date: "2026-10-02", consumedMicroUsd: "40000", hours: 2.5 }
      ]);
      deploymentSettingRepository.findNamedFilingsInOrganizationByDseqs.mockResolvedValue(
        new Map([
          ["1", { projectId: defaultProject.id, name: "web" }],
          ["2", { projectId: staging.id, name: null }]
        ])
      );

      const breakdown = await service.breakdown(RANGE);

      expect(breakdown).toEqual({
        ...RANGE,
        projects: [defaultProject, staging],
        days: [
          { date: "2026-10-01", projectId: defaultProject.id, consumedCents: 100 },
          { date: "2026-10-01", projectId: staging.id, consumedCents: 200 },
          { date: "2026-10-02", projectId: defaultProject.id, consumedCents: 50 },
          { date: "2026-10-02", projectId: null, consumedCents: 4 }
        ],
        deployments: [
          { dseq: "2", name: null, projectId: staging.id, consumedCents: 200, hours: 24, gpuHours: 0, gpuModels: [] },
          { dseq: "1", name: "web", projectId: defaultProject.id, consumedCents: 150, hours: 36, gpuHours: 0, gpuModels: [] },
          { dseq: "3", name: null, projectId: null, consumedCents: 4, hours: 2.5, gpuHours: 0, gpuModels: [] }
        ]
      });
      expect(deploymentSpendRepository.findDailyConsumption).toHaveBeenCalledWith({ owners: [wallet.address], ...RANGE });
      expect(deploymentSpendRepository.findGpuUsage).toHaveBeenCalledWith({ owners: [wallet.address], ...RANGE });
      expect(deploymentSettingRepository.findNamedFilingsInOrganizationByDseqs).toHaveBeenCalledWith(organizationId, ["1", "2", "1", "3"]);
    });

    it("gives each deployment its gpu hours rounded to hundredths and the display names of the models it asked for", async () => {
      const { service, deploymentSpendRepository } = setup({ role: "owner" });
      deploymentSpendRepository.findDailyConsumption.mockResolvedValue([
        { dseq: "1", date: "2026-10-01", consumedMicroUsd: "3000000", hours: 3 },
        { dseq: "2", date: "2026-10-01", consumedMicroUsd: "1000000", hours: 3 }
      ]);
      deploymentSpendRepository.findGpuUsage.mockResolvedValue([{ dseq: "1", gpuHours: 6.004, gpuModels: ["rtx4090", "h100"] }]);

      const breakdown = await service.breakdown(RANGE);

      expect(breakdown.deployments.map(({ dseq, gpuHours, gpuModels }) => ({ dseq, gpuHours, gpuModels }))).toEqual([
        { dseq: "1", gpuHours: 6, gpuModels: ["H100", "RTX 4090"] },
        { dseq: "2", gpuHours: 0, gpuModels: [] }
      ]);
    });

    it("sums a project's deployments before rounding each day to cents", async () => {
      const { service, projects, deploymentSpendRepository, deploymentSettingRepository } = setup({ role: "owner" });
      deploymentSpendRepository.findDailyConsumption.mockResolvedValue([
        { dseq: "1", date: "2026-10-01", consumedMicroUsd: "6000", hours: 1 },
        { dseq: "2", date: "2026-10-01", consumedMicroUsd: "6000", hours: 1 }
      ]);
      deploymentSettingRepository.findNamedFilingsInOrganizationByDseqs.mockResolvedValue(
        new Map([
          ["1", { projectId: projects[0].id, name: null }],
          ["2", { projectId: projects[0].id, name: null }]
        ])
      );

      const breakdown = await service.breakdown(RANGE);

      expect(breakdown.days).toEqual([{ date: "2026-10-01", projectId: projects[0].id, consumedCents: 1 }]);
      expect(breakdown.deployments.map(({ dseq, consumedCents }) => [dseq, consumedCents])).toEqual([
        ["1", 1],
        ["2", 1]
      ]);
    });

    it("leaves out a day that rounds to no spend but keeps the deployment that ran", async () => {
      const { service, deploymentSpendRepository } = setup({ role: "owner" });
      deploymentSpendRepository.findDailyConsumption.mockResolvedValue([{ dseq: "1", date: "2026-10-01", consumedMicroUsd: "4999", hours: 3.14159 }]);

      const breakdown = await service.breakdown(RANGE);

      expect(breakdown.days).toEqual([]);
      expect(breakdown.deployments).toEqual([{ dseq: "1", name: null, projectId: null, consumedCents: 0, hours: 3.14, gpuHours: 0, gpuModels: [] }]);
    });

    it("orders deployments that spent the same by dseq", async () => {
      const { service, deploymentSpendRepository } = setup({ role: "owner" });
      deploymentSpendRepository.findDailyConsumption.mockResolvedValue([
        { dseq: "20", date: "2026-10-01", consumedMicroUsd: "10000", hours: 1 },
        { dseq: "10", date: "2026-10-01", consumedMicroUsd: "10000", hours: 1 }
      ]);

      const breakdown = await service.breakdown(RANGE);

      expect(breakdown.deployments.map(({ dseq }) => dseq)).toEqual(["10", "20"]);
    });

    it.each<OrganizationRole>(["member", "viewer"])("gives a %s only the deployments of the projects it was granted", async role => {
      const { service, projects, deploymentSpendRepository, deploymentSettingRepository } = setup({ role, grantedProjectIndexes: [1] });
      deploymentSpendRepository.findDailyConsumption.mockResolvedValue([
        { dseq: "1", date: "2026-10-01", consumedMicroUsd: "1000000", hours: 24 },
        { dseq: "2", date: "2026-10-01", consumedMicroUsd: "2000000", hours: 24 },
        { dseq: "3", date: "2026-10-01", consumedMicroUsd: "3000000", hours: 24 }
      ]);
      deploymentSettingRepository.findNamedFilingsInOrganizationByDseqs.mockResolvedValue(
        new Map([
          ["1", { projectId: projects[0].id, name: null }],
          ["2", { projectId: projects[1].id, name: null }]
        ])
      );

      const breakdown = await service.breakdown(RANGE);

      expect(breakdown.projects).toEqual([projects[1]]);
      expect(breakdown.days).toEqual([{ date: "2026-10-01", projectId: projects[1].id, consumedCents: 200 }]);
      expect(breakdown.deployments.map(({ dseq }) => dseq)).toEqual(["2"]);
    });

    it("leaves the gpu hours of a project a member was not granted out of its report", async () => {
      const { service, projects, deploymentSpendRepository, deploymentSettingRepository } = setup({ role: "member", grantedProjectIndexes: [1] });
      deploymentSpendRepository.findDailyConsumption.mockResolvedValue([
        { dseq: "1", date: "2026-10-01", consumedMicroUsd: "1000000", hours: 24 },
        { dseq: "2", date: "2026-10-01", consumedMicroUsd: "2000000", hours: 24 }
      ]);
      deploymentSpendRepository.findGpuUsage.mockResolvedValue([
        { dseq: "1", gpuHours: 48, gpuModels: ["a100"] },
        { dseq: "2", gpuHours: 24, gpuModels: ["h100"] }
      ]);
      deploymentSettingRepository.findNamedFilingsInOrganizationByDseqs.mockResolvedValue(
        new Map([
          ["1", { projectId: projects[0].id, name: null }],
          ["2", { projectId: projects[1].id, name: null }]
        ])
      );

      const breakdown = await service.breakdown(RANGE);

      expect(breakdown.deployments.map(({ dseq, gpuHours, gpuModels }) => ({ dseq, gpuHours, gpuModels }))).toEqual([
        { dseq: "2", gpuHours: 24, gpuModels: ["H100"] }
      ]);
    });

    it("gives the billing role every deployment, unassigned ones included", async () => {
      const { service, deploymentSpendRepository } = setup({ role: "billing" });
      deploymentSpendRepository.findDailyConsumption.mockResolvedValue([{ dseq: "3", date: "2026-10-01", consumedMicroUsd: "3000000", hours: 24 }]);

      const breakdown = await service.breakdown(RANGE);

      expect(breakdown.deployments.map(({ dseq }) => dseq)).toEqual(["3"]);
    });

    it("lists a deleted project only while one of its deployments has spend in the range", async () => {
      const organizationId = faker.string.uuid();
      const live = createProject({ organizationId, isDefault: true });
      const deletedWithSpend = createProject({ organizationId, deletedAt: new Date() });
      const deletedWithout = createProject({ organizationId, deletedAt: new Date() });
      const { service, deploymentSpendRepository, deploymentSettingRepository } = setup({
        role: "owner",
        organizationId,
        projects: [deletedWithout, deletedWithSpend, live]
      });
      deploymentSpendRepository.findDailyConsumption.mockResolvedValue([{ dseq: "1", date: "2026-10-01", consumedMicroUsd: "1000000", hours: 24 }]);
      deploymentSettingRepository.findNamedFilingsInOrganizationByDseqs.mockResolvedValue(new Map([["1", { projectId: deletedWithSpend.id, name: null }]]));

      const breakdown = await service.breakdown(RANGE);

      expect(breakdown.projects.map(({ id }) => id)).toEqual([live.id, deletedWithSpend.id]);
    });

    it("reads no spend for a caller who can see no project and not the organization", async () => {
      const { service, deploymentSpendRepository, userWalletRepository } = setup({ role: "member", grantedProjectIndexes: [] });

      const breakdown = await service.breakdown(RANGE);

      expect(breakdown).toEqual({ ...RANGE, projects: [], days: [], deployments: [] });
      expect(userWalletRepository.findOneBy).not.toHaveBeenCalled();
      expect(deploymentSpendRepository.findDailyConsumption).not.toHaveBeenCalled();
      expect(deploymentSpendRepository.findGpuUsage).not.toHaveBeenCalled();
    });

    it("refuses a request that runs in no organization", async () => {
      const { service } = setup({ role: "owner", withoutContext: true });

      await expect(service.breakdown(RANGE)).rejects.toMatchObject({ status: 403 });
    });
  });

  function setup(input: {
    role: OrganizationRole;
    organizationId?: string;
    projects?: ProjectOutput[];
    grantedProjectIndexes?: number[];
    projectScope?: ProjectScope;
    wallet?: ReturnType<typeof createUserWallet>;
    withoutContext?: boolean;
  }) {
    const organizationId = input.organizationId ?? faker.string.uuid();
    const projects = input.projects ?? [
      createProject({ organizationId, isDefault: true, createdAt: new Date("2026-01-01") }),
      createProject({ organizationId, createdAt: new Date("2026-02-01") })
    ];
    const grantedProjectIds = (input.grantedProjectIndexes ?? [0]).map(index => projects[index].id);
    const defaultScopes: Record<OrganizationRole, ProjectScope> = {
      owner: { kind: "all" },
      admin: { kind: "all" },
      member: createProjectsScope(grantedProjectIds),
      viewer: createProjectsScope(grantedProjectIds),
      billing: createProjectsScope([])
    };
    const context: OrganizationContext = createOrganizationContext({
      organizationId,
      role: input.role,
      projectScope: input.projectScope ?? defaultScopes[input.role]
    });
    const ability = createMongoAbility(organizationRules(createUser(), context));
    const wallet = input.wallet ?? createUserWallet({ organizationId, createdAt: new Date("2026-01-01") });

    const projectRepository = mock<ProjectRepository>({ find: vi.fn().mockResolvedValue(projects) });
    const userWalletRepository = mock<UserWalletRepository>({ findOneBy: vi.fn().mockResolvedValue(wallet) });
    const deploymentDepositRepository = mock<DeploymentDepositRepository>({
      findFirstRecordedAt: vi.fn().mockResolvedValue(undefined),
      findCountedDeposits: vi.fn().mockResolvedValue([]),
      sumCommittedByProject: vi.fn().mockResolvedValue([])
    });
    const deploymentSettingRepository = mock<DeploymentSettingRepository>({
      findProjectIdsInOrganizationByDseqs: vi.fn().mockResolvedValue(new Map()),
      findNamedFilingsInOrganizationByDseqs: vi.fn().mockResolvedValue(new Map())
    });
    const deploymentSpendRepository = mock<DeploymentSpendRepository>({
      findDeposits: vi.fn().mockResolvedValue([]),
      findConsumedByDeployment: vi.fn().mockResolvedValue([]),
      findDailyConsumption: vi.fn().mockResolvedValue([]),
      findGpuUsage: vi.fn().mockResolvedValue([])
    });
    const txManagerService = mock<TxManagerService>();
    const authService = mock<AuthService>();
    authService.ability = ability;
    const executionContextService = mock<ExecutionContextService>({
      get: vi.fn().mockReturnValue(input.withoutContext ? undefined : context) as ExecutionContextService["get"]
    });
    const logger = mock<ReturnType<CreateLogger>>();

    const service = new ProjectSpendService(
      projectRepository,
      userWalletRepository,
      deploymentDepositRepository,
      deploymentSettingRepository,
      deploymentSpendRepository,
      txManagerService,
      authService,
      executionContextService,
      new GpuFormattingService(),
      () => logger
    );

    return {
      service,
      organizationId,
      projects,
      wallet,
      projectRepository,
      userWalletRepository,
      deploymentDepositRepository,
      deploymentSettingRepository,
      deploymentSpendRepository,
      txManagerService,
      logger
    };
  }
});
