import createError from "http-errors";
import { inject, singleton } from "tsyringe";
import { z } from "zod";

import { type CreateLogger, LOGGER_FACTORY } from "@src/core";
import { TxService } from "@src/core/services/tx/tx.service";
import { isValidGithubSignature } from "@src/git-deployment/lib/github-signature/github-signature";
import { AppRepository } from "@src/git-deployment/repositories/app/app.repository";
import { GithubInstallationRepository } from "@src/git-deployment/repositories/github-installation/github-installation.repository";
import { GithubWebhookDeliveryRepository } from "@src/git-deployment/repositories/github-webhook-delivery/github-webhook-delivery.repository";
import { AppBuildService } from "@src/git-deployment/services/app-build/app-build.service";
import { GithubService } from "@src/git-deployment/services/github/github.service";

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
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly githubService: GithubService,
    private readonly githubWebhookDeliveryRepository: GithubWebhookDeliveryRepository,
    private readonly githubInstallationRepository: GithubInstallationRepository,
    private readonly appRepository: AppRepository,
    private readonly appBuildService: AppBuildService,
    private readonly txService: TxService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: GithubWebhookService.name });
  }

  /** The delivery is recorded in the transaction that acts on it, so a delivery that failed halfway is handled in full when GitHub sends it again. */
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
    const installations = await this.githubInstallationRepository
      .unscoped("git-deployment-webhooks")
      .findByInstallationIdAcrossOrganizations(String(push.installation.id));
    const apps = await this.appRepository.unscoped("git-deployment-webhooks").findFollowing(
      push.repository.full_name,
      installations.filter(({ removedAt }) => !removedAt).map(({ id }) => id)
    );

    for (const app of apps.filter(({ autoDeploy, productionBranch }) => autoDeploy && productionBranch === branch)) {
      const build = await this.appBuildService.queue(app, {
        trigger: "push",
        branch,
        commit: { sha: commit.id, message: commit.message, author: commit.author?.name ?? null }
      });
      this.#logger.info({ event: "APP_BUILD_QUEUED_FROM_PUSH", appId: app.id, buildId: build.id });
    }
  }

  async #forgetDeletedInstallation(installation: z.infer<typeof InstallationSchema> | undefined): Promise<void> {
    if (installation?.action !== "deleted") return;

    await this.githubInstallationRepository.unscoped("git-deployment-webhooks").markRemovedAcrossOrganizations(String(installation.installation.id));
  }
}
