import createError from "http-errors";
import { singleton } from "tsyringe";
import { z } from "zod";

import { JobQueueService } from "@src/core";
import { TxService } from "@src/core/services/tx/tx.service";
import { isValidGithubSignature } from "@src/git-deployment/lib/github-signature/github-signature";
import { AppRepository } from "@src/git-deployment/repositories/app/app.repository";
import { GithubInstallationRepository } from "@src/git-deployment/repositories/github-installation/github-installation.repository";
import { GithubWebhookDeliveryRepository } from "@src/git-deployment/repositories/github-webhook-delivery/github-webhook-delivery.repository";
import { GithubService } from "@src/git-deployment/services/github/github.service";
import { QueuePushedAppBuild } from "@src/git-deployment/services/queue-pushed-app-build/queue-pushed-app-build.job";

const BRANCH_REF_PREFIX = "refs/heads/";
const SKIP_MARKERS = ["[skip ci]", "[ci skip]", "[skip deploy]"];
/** GitHub offers a delivery again for three days, so a delivery id is only kept for a while longer than that. */
const DELIVERY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

const PushSchema = z.object({
  ref: z.string(),
  deleted: z.boolean().optional(),
  repository: z.object({ full_name: z.string() }),
  installation: z.object({ id: z.number() }),
  head_commit: z
    .object({ id: z.string(), message: z.string(), author: z.object({ name: z.string() }).optional() })
    .nullable()
    .optional()
});

const InstallationSchema = z.object({ action: z.string(), installation: z.object({ id: z.number() }) });

export type GithubDelivery = { id: string; event: string; signature: string | undefined; payload: string };

/** Everything in a delivery is untrusted until the signature holds, and stays untrusted text afterwards: nothing in it reaches a command or a path. */
@singleton()
export class GithubWebhookService {
  constructor(
    private readonly githubService: GithubService,
    private readonly githubWebhookDeliveryRepository: GithubWebhookDeliveryRepository,
    private readonly githubInstallationRepository: GithubInstallationRepository,
    private readonly appRepository: AppRepository,
    private readonly jobQueueService: JobQueueService,
    private readonly txService: TxService
  ) {}

  /** The delivery is recorded in the transaction that queues its work, so a delivery that failed halfway is handled in full when it is sent again. */
  async receive({ id, event, signature, payload }: GithubDelivery): Promise<void> {
    const secret = this.githubService.app?.webhookSecret;

    if (!secret) throw createError(503, "GitHub is not connected to this Console environment");
    if (!isValidGithubSignature(secret, payload, signature)) throw createError(401, "Invalid signature");

    await this.txService.transaction(async () => {
      if (!(await this.githubWebhookDeliveryRepository.recordOnce({ id, event }))) return;
      await this.githubWebhookDeliveryRepository.deleteRecordedBefore(new Date(Date.now() - DELIVERY_RETENTION_MS));
      if (event === "push") await this.#deployPush(PushSchema.safeParse(JSON.parse(payload)).data);
      if (event === "installation") await this.#forgetDeletedInstallation(InstallationSchema.safeParse(JSON.parse(payload)).data);
    });
  }

  async #deployPush(push: z.infer<typeof PushSchema> | undefined): Promise<void> {
    const commit = push?.head_commit;

    if (!push || !commit || push.deleted || !push.ref.startsWith(BRANCH_REF_PREFIX)) return;
    if (SKIP_MARKERS.some(marker => commit.message.includes(marker))) return;

    const branch = push.ref.slice(BRANCH_REF_PREFIX.length);
    const receivedAt = new Date().toISOString();
    const installations = await this.githubInstallationRepository
      .unscoped("git-deployment-webhooks")
      .findByInstallationIdAcrossOrganizations(String(push.installation.id));
    const apps = await this.appRepository.unscoped("git-deployment-webhooks").findFollowing(
      push.repository.full_name,
      installations.filter(({ removedAt }) => !removedAt).map(({ id }) => id)
    );

    for (const app of apps.filter(({ autoDeploy, productionBranch }) => autoDeploy && productionBranch === branch)) {
      await this.jobQueueService.enqueue(
        new QueuePushedAppBuild({
          appId: app.id,
          branch,
          commit: { sha: commit.id, message: commit.message, author: commit.author?.name ?? null },
          receivedAt
        })
      );
    }
  }

  async #forgetDeletedInstallation(installation: z.infer<typeof InstallationSchema> | undefined): Promise<void> {
    if (installation?.action !== "deleted") return;

    await this.githubInstallationRepository.unscoped("git-deployment-webhooks").markRemovedAcrossOrganizations(String(installation.installation.id));
  }
}
