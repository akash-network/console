import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CreateLogger } from "@src/core";
import type { TxService } from "@src/core/services/tx/tx.service";
import { signGithubPayload } from "@src/git-deployment/lib/github-signature/github-signature";
import type { AppOutput, AppRepository } from "@src/git-deployment/repositories/app/app.repository";
import type {
  GithubInstallationOutput,
  GithubInstallationRepository
} from "@src/git-deployment/repositories/github-installation/github-installation.repository";
import type { GithubWebhookDeliveryRepository } from "@src/git-deployment/repositories/github-webhook-delivery/github-webhook-delivery.repository";
import type { AppBuildService } from "@src/git-deployment/services/app-build/app-build.service";
import type { GithubService } from "@src/git-deployment/services/github/github.service";
import { type GithubDelivery, GithubWebhookService } from "./github-webhook.service";

import { createApp, createAppBuild, createGithubInstallation } from "@test/seeders/git-deployment.seeder";

const WEBHOOK_SECRET = "webhook-secret";
const REPOSITORY = "akash-network/console";

describe(GithubWebhookService.name, () => {
  describe("receive", () => {
    describe("when GitHub reports a push", () => {
      it("queues a build of every App that deploys the pushed branch from a connected installation", async () => {
        const connected = createGithubInstallation({ installationId: "12345" });
        const removed = createGithubInstallation({ installationId: "12345", removedAt: new Date() });
        const deploying = createApp({ repository: REPOSITORY, productionBranch: "main", autoDeploy: true });
        const manual = createApp({ repository: REPOSITORY, productionBranch: "main", autoDeploy: false });
        const otherBranch = createApp({ repository: REPOSITORY, productionBranch: "develop", autoDeploy: true });
        const { service, appBuildService, unscopedInstallationRepository, unscopedAppRepository } = setup({
          installations: [connected, removed],
          apps: [deploying, manual, otherBranch]
        });

        await service.receive(delivery("push", pushPayload({})));

        expect(unscopedInstallationRepository.findByInstallationIdAcrossOrganizations).toHaveBeenCalledWith("12345");
        expect(unscopedAppRepository.findFollowing).toHaveBeenCalledWith(REPOSITORY, [connected.id]);
        expect(appBuildService.queue).toHaveBeenCalledTimes(1);
        expect(appBuildService.queue).toHaveBeenCalledWith(deploying, {
          trigger: "push",
          branch: "main",
          commit: { sha: "abc123", message: "Add dark mode", author: "Ada Lovelace" }
        });
      });

      it("records the delivery before acting on it", async () => {
        const { service, githubWebhookDeliveryRepository, txService } = setup({});

        await service.receive(delivery("push", pushPayload({})));

        expect(txService.transaction).toHaveBeenCalledTimes(1);
        expect(githubWebhookDeliveryRepository.recordOnce).toHaveBeenCalledWith({ id: "delivery-1", event: "push" });
      });

      it("forgets deliveries recorded more than a week ago, once GitHub no longer sends them again", async () => {
        vi.useFakeTimers({ now: new Date("2026-12-08T12:00:00.000Z"), toFake: ["Date"] });
        onTestFinished(() => {
          vi.useRealTimers();
        });
        const { service, githubWebhookDeliveryRepository } = setup({});

        await service.receive(delivery("push", pushPayload({})));

        expect(githubWebhookDeliveryRepository.deleteRecordedBefore).toHaveBeenCalledWith(new Date("2026-12-01T12:00:00.000Z"));
      });

      it("forgets nothing for a delivery GitHub sends again", async () => {
        const { service, githubWebhookDeliveryRepository } = setup({ isNewDelivery: false });

        await service.receive(delivery("push", pushPayload({})));

        expect(githubWebhookDeliveryRepository.deleteRecordedBefore).not.toHaveBeenCalled();
      });

      it("queues a build of a branch whose name has slashes", async () => {
        const app = createApp({ repository: REPOSITORY, productionBranch: "feature/dark-mode", autoDeploy: true });
        const { service, appBuildService } = setup({ installations: [createGithubInstallation()], apps: [app] });

        await service.receive(delivery("push", pushPayload({ ref: "refs/heads/feature/dark-mode" })));

        expect(appBuildService.queue).toHaveBeenCalledWith(app, expect.objectContaining({ branch: "feature/dark-mode" }));
      });

      it("queues a build with no author when the head commit has none", async () => {
        const app = createApp({ repository: REPOSITORY, productionBranch: "main", autoDeploy: true });
        const { service, appBuildService } = setup({ installations: [createGithubInstallation()], apps: [app] });

        await service.receive(delivery("push", pushPayload({ head_commit: { id: "abc123", message: "Add dark mode" } })));

        expect(appBuildService.queue).toHaveBeenCalledWith(app, expect.objectContaining({ commit: { sha: "abc123", message: "Add dark mode", author: null } }));
      });

      it("does nothing for a delivery GitHub sends again", async () => {
        const { service, appBuildService, unscopedInstallationRepository } = setup({
          isNewDelivery: false,
          installations: [createGithubInstallation()],
          apps: [createApp({ repository: REPOSITORY, productionBranch: "main", autoDeploy: true })]
        });

        await service.receive(delivery("push", pushPayload({})));

        expect(unscopedInstallationRepository.findByInstallationIdAcrossOrganizations).not.toHaveBeenCalled();
        expect(appBuildService.queue).not.toHaveBeenCalled();
      });

      it.each(["[skip ci]", "[ci skip]", "[skip deploy]"])("does nothing for a commit message containing %s", async marker => {
        const { service, appBuildService, unscopedInstallationRepository } = setup({
          installations: [createGithubInstallation()],
          apps: [createApp({ repository: REPOSITORY, productionBranch: "main", autoDeploy: true })]
        });

        await service.receive(delivery("push", pushPayload({ head_commit: { id: "abc123", message: `Fix a typo ${marker}` } })));

        expect(unscopedInstallationRepository.findByInstallationIdAcrossOrganizations).not.toHaveBeenCalled();
        expect(appBuildService.queue).not.toHaveBeenCalled();
      });

      it.each([
        ["a deleted branch", { deleted: true }],
        ["a push with no head commit", { head_commit: null }],
        ["a push without a head commit field", { head_commit: undefined }],
        ["a tag", { ref: "refs/tags/v1.0.0" }],
        ["a payload of the wrong shape", { repository: "akash-network/console" }]
      ])("does nothing for %s", async (_, overrides) => {
        const { service, appBuildService, unscopedInstallationRepository } = setup({
          installations: [createGithubInstallation()],
          apps: [createApp({ repository: REPOSITORY, productionBranch: "main", autoDeploy: true })]
        });

        await service.receive(delivery("push", pushPayload(overrides)));

        expect(unscopedInstallationRepository.findByInstallationIdAcrossOrganizations).not.toHaveBeenCalled();
        expect(appBuildService.queue).not.toHaveBeenCalled();
      });
    });

    it("acts on the event GitHub names, not on the shape of its payload", async () => {
      const { service, appBuildService, unscopedInstallationRepository } = setup({
        installations: [createGithubInstallation()],
        apps: [createApp({ repository: REPOSITORY, productionBranch: "main", autoDeploy: true })]
      });

      await service.receive(delivery("workflow_run", { ...pushPayload({}), action: "deleted" }));

      expect(appBuildService.queue).not.toHaveBeenCalled();
      expect(unscopedInstallationRepository.markRemovedAcrossOrganizations).not.toHaveBeenCalled();
    });

    describe("when GitHub reports an installation event", () => {
      it("marks a deleted installation removed in every organization", async () => {
        const { service, unscopedInstallationRepository } = setup({});

        await service.receive(delivery("installation", { action: "deleted", installation: { id: 12345 } }));

        expect(unscopedInstallationRepository.markRemovedAcrossOrganizations).toHaveBeenCalledWith("12345");
      });

      it("keeps an installation GitHub reports for another action", async () => {
        const { service, unscopedInstallationRepository } = setup({});

        await service.receive(delivery("installation", { action: "suspend", installation: { id: 12345 } }));

        expect(unscopedInstallationRepository.markRemovedAcrossOrganizations).not.toHaveBeenCalled();
      });

      it("keeps an installation whose event payload it cannot read", async () => {
        const { service, unscopedInstallationRepository } = setup({});

        await service.receive(delivery("installation", { action: "deleted" }));

        expect(unscopedInstallationRepository.markRemovedAcrossOrganizations).not.toHaveBeenCalled();
      });

      it("keeps the installation when a repository event reports a deleted repository", async () => {
        const { service, unscopedInstallationRepository } = setup({});

        await service.receive(delivery("repository", { action: "deleted", repository: { full_name: REPOSITORY }, installation: { id: 12345 } }));

        expect(unscopedInstallationRepository.markRemovedAcrossOrganizations).not.toHaveBeenCalled();
      });

      it("does nothing for a deletion GitHub sends again", async () => {
        const { service, unscopedInstallationRepository } = setup({ isNewDelivery: false });

        await service.receive(delivery("installation", { action: "deleted", installation: { id: 12345 } }));

        expect(unscopedInstallationRepository.markRemovedAcrossOrganizations).not.toHaveBeenCalled();
      });
    });

    it("throws a 401 for a delivery signed with another secret", async () => {
      const { service, txService } = setup({});
      const payload = JSON.stringify(pushPayload({}));

      await expect(
        service.receive({ id: "delivery-1", event: "push", payload, signature: signGithubPayload("another-secret", payload) })
      ).rejects.toMatchObject({
        status: 401,
        message: "Invalid signature"
      });
      expect(txService.transaction).not.toHaveBeenCalled();
    });

    it("throws a 401 for an unsigned delivery", async () => {
      const { service, txService } = setup({});

      await expect(service.receive({ id: "delivery-1", event: "push", payload: JSON.stringify(pushPayload({})), signature: undefined })).rejects.toMatchObject({
        status: 401,
        message: "Invalid signature"
      });
      expect(txService.transaction).not.toHaveBeenCalled();
    });

    it("throws a 503 when the GitHub App is not configured", async () => {
      const { service, txService } = setup({ isAppConfigured: false });

      await expect(service.receive(delivery("push", pushPayload({})))).rejects.toMatchObject({
        status: 503,
        message: "GitHub is not connected to this Console environment"
      });
      expect(txService.transaction).not.toHaveBeenCalled();
    });
  });

  it("creates the logger with the service context", () => {
    const { createLogger } = setup({});

    expect(createLogger).toHaveBeenCalledWith({ context: GithubWebhookService.name });
  });

  function pushPayload(overrides: Record<string, unknown>) {
    return {
      ref: "refs/heads/main",
      deleted: false,
      repository: { full_name: REPOSITORY },
      installation: { id: 12345 },
      head_commit: { id: "abc123", message: "Add dark mode", author: { name: "Ada Lovelace" } },
      ...overrides
    };
  }

  function delivery(event: string, body: object): GithubDelivery {
    const payload = JSON.stringify(body);

    return { id: "delivery-1", event, payload, signature: signGithubPayload(WEBHOOK_SECRET, payload) };
  }

  function setup(input: { isAppConfigured?: boolean; isNewDelivery?: boolean; installations?: GithubInstallationOutput[]; apps?: AppOutput[] }) {
    const githubService = mock<GithubService>({
      app:
        input.isAppConfigured === false
          ? undefined
          : {
              appId: "12345",
              slug: "akash-console",
              privateKey: "private-key",
              clientId: "client-id",
              clientSecret: "client-secret",
              webhookSecret: WEBHOOK_SECRET
            }
    });
    const githubWebhookDeliveryRepository = mock<GithubWebhookDeliveryRepository>();
    githubWebhookDeliveryRepository.recordOnce.mockResolvedValue(input.isNewDelivery ?? true);
    const githubInstallationRepository = mock<GithubInstallationRepository>();
    const unscopedInstallationRepository = mock<GithubInstallationRepository>();
    githubInstallationRepository.unscoped.calledWith("git-deployment-webhooks").mockReturnValue(unscopedInstallationRepository);
    unscopedInstallationRepository.findByInstallationIdAcrossOrganizations.mockResolvedValue(input.installations ?? []);
    const appRepository = mock<AppRepository>();
    const unscopedAppRepository = mock<AppRepository>();
    appRepository.unscoped.calledWith("git-deployment-webhooks").mockReturnValue(unscopedAppRepository);
    unscopedAppRepository.findFollowing.mockResolvedValue(input.apps ?? []);
    const appBuildService = mock<AppBuildService>();
    appBuildService.queue.mockImplementation(async app => createAppBuild({ appId: app.id }));
    const txService = mock<TxService>();
    txService.transaction.mockImplementation(async callback => await callback());
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const service = new GithubWebhookService(
      githubService,
      githubWebhookDeliveryRepository,
      githubInstallationRepository,
      appRepository,
      appBuildService,
      txService,
      createLogger
    );

    return {
      service,
      githubService,
      githubWebhookDeliveryRepository,
      unscopedInstallationRepository,
      unscopedAppRepository,
      appBuildService,
      txService,
      logger,
      createLogger
    };
  }
});
