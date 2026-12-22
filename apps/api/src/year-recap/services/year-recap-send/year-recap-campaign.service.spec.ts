import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CreateLogger, JobQueueService } from "@src/core";
import type { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import type { UserOutput, UserRepository } from "@src/user/repositories";
import type { YearRecapView } from "@src/year-recap/lib/year-recap-view/year-recap-view";
import { yearRecapWindow } from "@src/year-recap/lib/year-recap-window/year-recap-window";
import type { YearRecapAudienceRepository } from "@src/year-recap/repositories/year-recap-audience/year-recap-audience.repository";
import type { YearRecapBuilder, YearRecapService } from "@src/year-recap/services/year-recap/year-recap.service";
import { SendYearRecap } from "./send-year-recap.job";
import { YearRecapCampaignService } from "./year-recap-campaign.service";

const BUILDERS: YearRecapBuilder[] = [
  { userId: "busy", address: "akash1busy", deployments: 40, topPercent: 34 },
  { userId: "steady", address: "akash1steady", deployments: 9, topPercent: 67 },
  { userId: "quiet", address: "akash1quiet", deployments: 1, topPercent: 100 }
];

describe(YearRecapCampaignService.name, () => {
  describe("send", () => {
    it("queues one recap per builder, each carrying the community size and their standing", async () => {
      const { service, jobQueueService, yearRecapService, logger } = setup();

      const result = await service.send({ year: 2026, dryRun: false });

      expect(yearRecapService.findBuilders).toHaveBeenCalledWith(yearRecapWindow(2026));
      expect(jobQueueService.enqueue.mock.calls).toEqual([
        [new SendYearRecap({ userId: "busy", address: "akash1busy", year: 2026, builders: 3, topPercent: 34 }), { singletonKey: "year-recap:2026:busy" }],
        [new SendYearRecap({ userId: "steady", address: "akash1steady", year: 2026, builders: 3, topPercent: 67 }), { singletonKey: "year-recap:2026:steady" }],
        [new SendYearRecap({ userId: "quiet", address: "akash1quiet", year: 2026, builders: 3, topPercent: 100 }), { singletonKey: "year-recap:2026:quiet" }]
      ]);
      expect(result).toEqual({ builders: 3, recipients: 3, enqueued: 3 });
      expect(logger.info).toHaveBeenCalledWith({ event: "YEAR_RECAP_CAMPAIGN", year: 2026, builders: 3, recipients: 3, enqueued: 3, dryRun: false });
    });

    it("counts only the recaps the queue took, leaving out one already queued", async () => {
      const { service, jobQueueService } = setup();
      jobQueueService.enqueue.mockResolvedValueOnce("job-1").mockResolvedValueOnce(null).mockResolvedValueOnce("job-3");

      await expect(service.send({ year: 2026, dryRun: false })).resolves.toMatchObject({ recipients: 3, enqueued: 2 });
    });

    it("queues nothing on a dry run and reports who would be queued", async () => {
      const { service, jobQueueService } = setup();

      await expect(service.send({ year: 2026, dryRun: true })).resolves.toEqual({ builders: 3, recipients: 3, enqueued: 0 });
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("narrows to the accounts with the given emails while still ranking them against everyone", async () => {
      const { service, jobQueueService, audienceRepository } = setup();
      audienceRepository.findUserIdsByEmails.mockResolvedValue(["quiet", "nobody"]);

      const result = await service.send({ year: 2026, dryRun: false, emails: ["quiet@example.com", "nobody@example.com"] });

      expect(audienceRepository.findUserIdsByEmails).toHaveBeenCalledWith(["quiet@example.com", "nobody@example.com"]);
      expect(jobQueueService.enqueue.mock.calls.map(([job]) => job.data)).toEqual([
        { userId: "quiet", address: "akash1quiet", year: 2026, builders: 3, topPercent: 100 }
      ]);
      expect(result).toEqual({ builders: 3, recipients: 1, enqueued: 1 });
    });

    it("narrows to the most active builders", async () => {
      const { service, jobQueueService, audienceRepository } = setup();

      await service.send({ year: 2026, dryRun: false, top: 2 });

      expect(audienceRepository.findUserIdsByEmails).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue.mock.calls.map(([job]) => (job as SendYearRecap).data.userId)).toEqual(["busy", "steady"]);
    });
  });

  describe("preview", () => {
    it("renders each recipient's email with the console links and the notifications service's placeholders made inert", async () => {
      const { service, yearRecapService, userRepository } = setup();
      const busy = mock<UserOutput>({ id: "busy", email: "busy@example.com" });
      userRepository.findById.mockResolvedValue(busy);

      const previews = await service.preview({ year: 2026, top: 1 });

      expect(previews).toEqual([{ userId: "busy", email: "busy@example.com", deployments: 40, html: expect.stringContaining(">40</h1>") }]);
      expect(previews[0].html).toContain(
        '<a href="https://console.akash.network/?utm_source=email&amp;utm_medium=email&amp;utm_campaign=year-recap-2026&amp;utm_content=open-console" class="cta-link"'
      );
      expect(previews[0].html).toContain(
        '<a href="https://console.akash.network/user/settings?utm_source=email&amp;utm_medium=email&amp;utm_campaign=year-recap-2026&amp;utm_content=email-preferences"'
      );
      expect(previews[0].html).toContain('<a href="#"');
      expect(previews[0].html).not.toContain("{{");
      expect(yearRecapService.viewFor).toHaveBeenCalledWith({
        user: busy,
        address: "akash1busy",
        window: yearRecapWindow(2026),
        standing: { builders: 3, topPercent: 34 }
      });
    });

    it("skips a recipient whose account is gone or who has nothing to recap", async () => {
      const { service, yearRecapService, userRepository } = setup();
      userRepository.findById.mockImplementation(async id => (id === "busy" ? undefined : mock<UserOutput>({ id, email: `${id}@example.com` })));
      yearRecapService.viewFor.mockImplementation(async ({ address }) => (address === "akash1steady" ? undefined : viewOf("1")));

      const previews = await service.preview({ year: 2026 });

      expect(previews.map(preview => preview.userId)).toEqual(["quiet"]);
    });
  });

  function viewOf(deployments: string): YearRecapView {
    return {
      year: 2026,
      windowLabel: "Jan 1 – Nov 30, 2026",
      greeting: "Here's your year.",
      deployments,
      months: [{ letter: "J", heightPx: 92, isBusiest: true }],
      busiestMonth: "January, 1 deployment",
      stats: []
    };
  }

  function setup() {
    const yearRecapService = mock<YearRecapService>();
    yearRecapService.findBuilders.mockResolvedValue(BUILDERS);
    yearRecapService.viewFor.mockResolvedValue(viewOf("40"));
    const userRepository = mock<UserRepository>();
    const audienceRepository = mock<YearRecapAudienceRepository>();
    const jobQueueService = mock<JobQueueService>();
    jobQueueService.enqueue.mockResolvedValue("job-id");
    const deploymentConfigService = mock<DeploymentConfigService>();
    deploymentConfigService.get.mockReturnValue("https://console.akash.network");
    const logger = mock<ReturnType<CreateLogger>>();
    const service = new YearRecapCampaignService(yearRecapService, userRepository, audienceRepository, jobQueueService, deploymentConfigService, () => logger);

    return { service, yearRecapService, userRepository, audienceRepository, jobQueueService, logger };
  }
});
