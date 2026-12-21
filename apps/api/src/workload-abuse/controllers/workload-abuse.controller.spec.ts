import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";

import type {
  BehaviouralReplaySummary,
  BehaviouralSignalReplayService
} from "@src/workload-abuse/services/behavioural-signal-replay/behavioural-signal-replay.service";
import type { EmailDomainMailProfileService } from "@src/workload-abuse/services/email-domain-mail-profile/email-domain-mail-profile.service";
import type { ProbeEvidenceService } from "@src/workload-abuse/services/probe-evidence/probe-evidence.service";
import type { TrialAbuseEnforcementJobService } from "@src/workload-abuse/services/trial-abuse-enforcement-job/trial-abuse-enforcement-job.service";
import type { TrialWorkloadProbeJobService } from "@src/workload-abuse/services/trial-workload-probe-job/trial-workload-probe-job.service";
import { WorkloadAbuseController } from "./workload-abuse.controller";

describe(WorkloadAbuseController.name, () => {
  it("runs the probe sweep and the enforcement sweep with the same options", async () => {
    const { controller, probeJobService, enforcementJobService } = setup();

    await controller.probeTrialDeployments({ dryRun: true });

    expect(probeJobService.reconcile).toHaveBeenCalledWith({ dryRun: true });
    expect(enforcementJobService.reconcile).toHaveBeenCalledWith({ dryRun: true });
  });

  it("still runs the enforcement sweep when the probe sweep fails, then reports that failure", async () => {
    const { controller, probeJobService, enforcementJobService } = setup();
    const error = new Error("db down");
    probeJobService.reconcile.mockRejectedValue(error);

    await expect(controller.probeTrialDeployments({ dryRun: false })).rejects.toBe(error);

    expect(enforcementJobService.reconcile).toHaveBeenCalledWith({ dryRun: false });
  });

  it("reports both failures when both sweeps fail", async () => {
    const { controller, probeJobService, enforcementJobService } = setup();
    const probeError = new Error("probe db down");
    const enforcementError = new Error("queue down");
    probeJobService.reconcile.mockRejectedValue(probeError);
    enforcementJobService.reconcile.mockRejectedValue(enforcementError);

    await expect(controller.probeTrialDeployments({ dryRun: false })).rejects.toMatchObject({ errors: [probeError, enforcementError] });
  });

  it("purges expired evidence once the sweeps settle", async () => {
    const { controller, probeEvidenceService } = setup();

    await controller.probeTrialDeployments({ dryRun: false });

    expect(probeEvidenceService.purgeExpired).toHaveBeenCalledTimes(1);
  });

  it("purges expired evidence even when a sweep fails", async () => {
    const { controller, probeJobService, probeEvidenceService } = setup();
    probeJobService.reconcile.mockRejectedValue(new Error("db down"));

    await expect(controller.probeTrialDeployments({ dryRun: false })).rejects.toThrow("db down");

    expect(probeEvidenceService.purgeExpired).toHaveBeenCalledTimes(1);
  });

  it("deletes nothing on a dry run", async () => {
    const { controller, probeEvidenceService } = setup();

    await controller.probeTrialDeployments({ dryRun: true });

    expect(probeEvidenceService.purgeExpired).not.toHaveBeenCalled();
  });

  it("returns the replay of the window it was asked for", async () => {
    const { controller, behaviouralSignalReplayService } = setup();
    const summary = mock<BehaviouralReplaySummary>({ deployments: [] });
    behaviouralSignalReplayService.replay.mockResolvedValue(summary);
    const options = { since: new Date("2026-08-01T00:00:00.000Z") };

    await expect(controller.replayBehaviouralSignals(options)).resolves.toBe(summary);

    expect(behaviouralSignalReplayService.replay).toHaveBeenCalledWith(options);
  });

  describe("recordBlockedDomainMailServers", () => {
    it("records the mail servers of blocked domains that have none and returns the counts", async () => {
      const { controller, emailDomainMailProfileService } = setup();
      emailDomainMailProfileService.recordMissingBlockedDomainProfiles.mockResolvedValue({ found: 3, recorded: 2 });

      expect(await controller.recordBlockedDomainMailServers()).toEqual({ found: 3, recorded: 2 });
    });
  });

  function setup() {
    const probeJobService = mock<TrialWorkloadProbeJobService>();
    probeJobService.reconcile.mockResolvedValue();
    const enforcementJobService = mock<TrialAbuseEnforcementJobService>();
    enforcementJobService.reconcile.mockResolvedValue();
    const probeEvidenceService = mock<ProbeEvidenceService>();
    const behaviouralSignalReplayService = mock<BehaviouralSignalReplayService>();
    const emailDomainMailProfileService = mock<EmailDomainMailProfileService>();
    const controller = new WorkloadAbuseController(
      probeJobService,
      enforcementJobService,
      probeEvidenceService,
      behaviouralSignalReplayService,
      emailDomainMailProfileService
    );

    return { controller, probeJobService, enforcementJobService, probeEvidenceService, behaviouralSignalReplayService, emailDomainMailProfileService };
  }
});
