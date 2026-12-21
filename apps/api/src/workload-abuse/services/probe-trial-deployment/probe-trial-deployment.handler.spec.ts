import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { UserWalletRepository } from "@src/billing/repositories";
import type { CreateLogger, JobQueueService } from "@src/core";
import type {
  WorkloadAbuseDetectionOutput,
  WorkloadAbuseDetectionRepository
} from "@src/workload-abuse/repositories/workload-abuse-detection/workload-abuse-detection.repository";
import type {
  WorkloadProbeEvidenceOutput,
  WorkloadProbeEvidenceRepository
} from "@src/workload-abuse/repositories/workload-probe-evidence/workload-probe-evidence.repository";
import { EnforceTrialAbuse } from "@src/workload-abuse/services/enforce-trial-abuse/enforce-trial-abuse.handler";
import type { ProbeEvidenceService, RecordedBehaviouralFindings } from "@src/workload-abuse/services/probe-evidence/probe-evidence.service";
import type { ProbeReport, TrialWorkloadProbeService } from "@src/workload-abuse/services/trial-workload-probe/trial-workload-probe.service";
import type { TrialWorkloadProbeJobService } from "@src/workload-abuse/services/trial-workload-probe-job/trial-workload-probe-job.service";
import type { WorkloadAbuseConfigService } from "@src/workload-abuse/services/workload-abuse-config/workload-abuse-config.service";
import type { WorkloadAbuseInstrumentationService } from "@src/workload-abuse/services/workload-abuse-instrumentation/workload-abuse-instrumentation.service";
import { ProbeTrialDeploymentHandler } from "./probe-trial-deployment.handler";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";

const PAYLOAD = { walletId: 42, dseq: "1000001", attempt: 2, leaseCreatedAt: "2026-01-01T12:00:00.000Z", version: 1 as const };

describe(ProbeTrialDeploymentHandler.name, () => {
  it("does nothing while probing is disabled", async () => {
    const { handler, probeService, probeJobService } = setup({ enabled: false });

    await handler.handle(PAYLOAD);

    expect(probeService.probe).not.toHaveBeenCalled();
    expect(probeJobService.scheduleNext).not.toHaveBeenCalled();
  });

  it("stops without rescheduling when the wallet is gone or no longer on trial", async () => {
    const { handler: missing, probeService: missingProbe } = setup({ wallet: null });
    const { handler: paying, probeService: payingProbe, probeJobService } = setup({ wallet: createUserWallet({ isTrialing: false }) });

    await missing.handle(PAYLOAD);
    await paying.handle(PAYLOAD);

    expect(missingProbe.probe).not.toHaveBeenCalled();
    expect(payingProbe.probe).not.toHaveBeenCalled();
    expect(probeJobService.scheduleNext).not.toHaveBeenCalled();
  });

  it("stops without rescheduling once the deployment has no live lease", async () => {
    const { handler, probeJobService, detectionRepository } = setup({ report: createReport({ probeStatus: "no_live_lease" }) });

    await handler.handle(PAYLOAD);

    expect(probeJobService.scheduleNext).not.toHaveBeenCalled();
    expect(detectionRepository.create).not.toHaveBeenCalled();
  });

  it("reschedules a clean probe and records no detection", async () => {
    const { handler, probeJobService, detectionRepository, instrumentation } = setup({ report: createReport({ verdict: "clean" }) });

    await handler.handle(PAYLOAD);

    expect(detectionRepository.create).not.toHaveBeenCalled();
    expect(probeJobService.scheduleNext).toHaveBeenCalledWith(PAYLOAD);
    expect(instrumentation.recordProbe).toHaveBeenCalledWith(expect.objectContaining({ verdict: "clean", probeStatus: "probed" }));
  });

  it("records evidence on a clean probe with the collected evidence and no detection id", async () => {
    const shellEvidence = [{ service: "web", provider: "akash1provider", status: "completed" as const, evidence: "--accel\naccel: unavailable" }];
    const { handler, wallet, probeEvidenceService } = setup({ report: createReport({ verdict: "clean", shellEvidence }) });

    await handler.handle(PAYLOAD);

    expect(probeEvidenceService.recordEvidence).toHaveBeenCalledWith({
      walletId: wallet.id,
      dseq: PAYLOAD.dseq,
      verdict: "clean",
      detectionId: undefined,
      shellEvidence
    });
  });

  it("records evidence with the detection id on a probe that lands a detection", async () => {
    const { handler, probeEvidenceService } = setup({ report: createReport({ verdict: "hard" }) });

    await handler.handle(PAYLOAD);

    expect(probeEvidenceService.recordEvidence).toHaveBeenCalledWith(expect.objectContaining({ detectionId: "detection-1" }));
  });

  it("logs the recorded evidence services for the probe run", async () => {
    const { handler, logger } = setup({ report: createReport({ verdict: "clean" }) });

    await handler.handle(PAYLOAD);

    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "TRIAL_WORKLOAD_EVIDENCE_RECORDED", services: ["ssh"] }));
  });

  it("says nothing about recorded evidence when the probe reached no service", async () => {
    const { handler, logger } = setup({ report: createReport({ verdict: "clean", shellEvidence: [] }) });

    await handler.handle(PAYLOAD);

    expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "TRIAL_WORKLOAD_EVIDENCE_RECORDED" }));
  });

  it("records no evidence when the deployment has no live lease", async () => {
    const { handler, probeEvidenceService } = setup({ report: createReport({ probeStatus: "no_live_lease", shellEvidence: [] }) });

    await handler.handle(PAYLOAD);

    expect(probeEvidenceService.recordEvidence).not.toHaveBeenCalled();
  });

  it("hands the rows it just wrote to the behavioural signals", async () => {
    const evidenceRows = [mock<WorkloadProbeEvidenceOutput>({ id: "evidence-1", service: "web", netShape: null })];
    const { handler, probeEvidenceService } = setup({ report: createReport({ verdict: "clean" }), evidenceRows });

    await handler.handle(PAYLOAD);

    expect(probeEvidenceService.recordBehaviouralFindings).toHaveBeenCalledWith(evidenceRows);
  });

  it("logs the signals recorded for each service they fired on", async () => {
    const { handler, logger } = setup({
      report: createReport({ verdict: "clean" }),
      behaviouralFindings: [{ evidenceId: "evidence-1", service: "web", findings: [{ signal: "network_isolated", detail: {} }] }]
    });

    await handler.handle(PAYLOAD);

    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ event: "TRIAL_WORKLOAD_BEHAVIOURAL_FINDING", service: "web", evidenceId: "evidence-1", signals: ["network_isolated"] })
    );
  });

  it("logs what the shell saw for every verdict, cut so the line survives log shipping", async () => {
    const { handler, logger } = setup({ report: createReport({ verdict: "clean", excerpt: "x".repeat(5_000) }) });

    await handler.handle(PAYLOAD);

    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "TRIAL_WORKLOAD_PROBED", verdict: "clean", evidence: "x".repeat(4_096) }));
  });

  it("logs the names but not the contents of the files the shell read", async () => {
    const excerpt = '--- shell web\n--recent-conf\n== /app/auth_keys.json\n| {"session_hmac_key":"secret"}';
    const { handler, logger } = setup({ report: createReport({ verdict: "clean", excerpt }) });

    await handler.handle(PAYLOAD);

    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ event: "TRIAL_WORKLOAD_PROBED", evidence: "--- shell web\n--recent-conf\n== /app/auth_keys.json" })
    );
  });

  it("cuts the logged evidence by bytes, so multibyte output a workload controls cannot outgrow the line budget", async () => {
    const multibyte = "\u65e5";
    const { handler, logger } = setup({ report: createReport({ verdict: "clean", excerpt: multibyte.repeat(5_000) }) });

    await handler.handle(PAYLOAD);

    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "TRIAL_WORKLOAD_PROBED", evidence: multibyte.repeat(1_365) }));
  });

  it("records a suspicious workload for review and keeps probing it", async () => {
    const report = createReport({ verdict: "soft" });
    const { handler, wallet, probeJobService, detectionRepository, logger } = setup({ report });

    await handler.handle(PAYLOAD);

    expect(detectionRepository.create).toHaveBeenCalledWith({
      userId: wallet.userId,
      walletId: wallet.id,
      dseq: PAYLOAD.dseq,
      provider: "akash1provider",
      verdict: "soft",
      probeStatus: "probed",
      signals: report.signals,
      evidenceExcerpt: report.excerpt
    });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "TRIAL_WORKLOAD_SUSPICIOUS", detectionId: "detection-1" }));
    expect(probeJobService.scheduleNext).toHaveBeenCalledWith(PAYLOAD);
  });

  it("stores the names but not the contents of the files the shell read", async () => {
    const excerpt = '[soft/pool-port] shell:ssh: pool:3333\n--- shell ssh\n--files\n== /tmp/app.json\n| {"api_key":"secret","pool":"pool:3333"}';
    const { handler, detectionRepository } = setup({ report: createReport({ verdict: "soft", excerpt }) });

    await handler.handle(PAYLOAD);

    expect(detectionRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ evidenceExcerpt: "[soft/pool-port] shell:ssh: pool:3333\n--- shell ssh\n--files\n== /tmp/app.json" })
    );
  });

  it("records confirmed mining and stops probing the deployment", async () => {
    const { handler, probeJobService, detectionRepository, instrumentation, logger } = setup({ report: createReport({ verdict: "hard" }) });

    await handler.handle(PAYLOAD);

    expect(detectionRepository.create).toHaveBeenCalledWith(expect.objectContaining({ verdict: "hard" }));
    expect(instrumentation.recordDetection).toHaveBeenCalledWith("hard");
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "TRIAL_WORKLOAD_ABUSE_DETECTED" }));
    expect(probeJobService.scheduleNext).not.toHaveBeenCalled();
  });

  it("skips a wallet that has already been locked for abuse", async () => {
    const { handler, probeService } = setup({ wallet: createUserWallet({ isTrialing: true, abuseLockedAt: new Date() }) });

    await handler.handle(PAYLOAD);

    expect(probeService.probe).not.toHaveBeenCalled();
  });

  it("only records confirmed mining while enforcement is in detect mode", async () => {
    const { handler, jobQueueService, logger } = setup({ report: createReport({ verdict: "hard" }), enforcementMode: "detect" });

    await handler.handle(PAYLOAD);

    expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "TRIAL_WORKLOAD_ABUSE_ENFORCEMENT_DEFERRED", detectionId: "detection-1" }));
  });

  it("queues the wallet wipe for confirmed mining in enforce mode", async () => {
    const { handler, wallet, jobQueueService } = setup({ report: createReport({ verdict: "hard" }), enforcementMode: "enforce" });

    await handler.handle(PAYLOAD);

    expect(jobQueueService.enqueue).toHaveBeenCalledWith(new EnforceTrialAbuse({ walletId: wallet.id, detectionId: "detection-1" }), {
      singletonKey: `enforceTrialAbuse.${wallet.id}`
    });
  });

  it("records a detection and queues the wipe once the same shape holds across probes", async () => {
    const { handler, wallet, detectionRepository, jobQueueService, instrumentation } = setup({
      report: createReport({ verdict: "clean" }),
      behaviouralEnforcement: true,
      enforcementMode: "enforce",
      deploymentEvidence: createShapeHistory([10, 130, 250])
    });

    await handler.handle(PAYLOAD);

    expect(detectionRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        dseq: PAYLOAD.dseq,
        verdict: "behavioural",
        evidenceExcerpt: expect.stringContaining("service:web probes:3 spanMinutes:")
      })
    );
    expect(instrumentation.recordDetection).toHaveBeenCalledWith("behavioural");
    expect(jobQueueService.enqueue).toHaveBeenCalledWith(new EnforceTrialAbuse({ walletId: wallet.id, detectionId: "detection-1" }), {
      singletonKey: `enforceTrialAbuse.${wallet.id}`
    });
  });

  it("reads back at least as far as the window the shape has to span, however the probe cadence is set", async () => {
    const { handler, detectionRepository } = setup({
      report: createReport({ verdict: "clean" }),
      behaviouralEnforcement: true,
      probeIntervalMinutes: 10,
      maxAttempts: 5,
      minWindowMinutes: 120,
      deploymentEvidence: createShapeHistory([10, 130, 250])
    });

    await handler.handle(PAYLOAD);

    expect(detectionRepository.create).toHaveBeenCalledWith(expect.objectContaining({ verdict: "behavioural" }));
  });

  it("reads evidence back across the whole probe schedule when it outlasts the minimum window", async () => {
    const { handler, wallet, evidenceRepository } = setup({
      report: createReport({ verdict: "clean" }),
      behaviouralEnforcement: true,
      probeIntervalMinutes: 60,
      maxAttempts: 5,
      minWindowMinutes: 120,
      now: new Date("2026-09-20T12:00:00.000Z")
    });

    await handler.handle(PAYLOAD);

    expect(evidenceRepository.findRecentForDeployment).toHaveBeenCalledWith({
      walletId: wallet.id,
      dseq: PAYLOAD.dseq,
      since: new Date("2026-09-20T07:00:00.000Z")
    });
  });

  it("names every provider the shape was seen on and stops probing once it is recorded", async () => {
    const { handler, detectionRepository, probeJobService } = setup({
      report: createReport({
        verdict: "clean",
        leases: [
          {
            provider: "akash1first",
            hostUri: "https://first.example",
            gseq: 1,
            oseq: 1,
            services: ["web"],
            shellStatuses: ["completed"],
            logStatus: "completed"
          },
          {
            provider: "akash1second",
            hostUri: "https://second.example",
            gseq: 2,
            oseq: 1,
            services: ["web"],
            shellStatuses: ["completed"],
            logStatus: "completed"
          }
        ]
      }),
      behaviouralEnforcement: true,
      deploymentEvidence: createShapeHistory([10, 130, 250])
    });

    await handler.handle(PAYLOAD);

    expect(detectionRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "akash1first,akash1second",
        evidenceExcerpt: expect.stringMatching(/^\[behavioural\] service:web probes:3 spanMinutes:\d+\n\[soft\/pool-port\] shell:ssh: pool:3333$/)
      })
    );
    expect(probeJobService.scheduleNext).not.toHaveBeenCalled();
  });

  it("keeps probing while the shape has held for fewer probes than required", async () => {
    const { handler, detectionRepository, probeJobService } = setup({
      report: createReport({ verdict: "clean" }),
      behaviouralEnforcement: true,
      deploymentEvidence: createShapeHistory([10, 130])
    });

    await handler.handle(PAYLOAD);

    expect(detectionRepository.create).not.toHaveBeenCalled();
    expect(probeJobService.scheduleNext).toHaveBeenCalledWith(PAYLOAD);
  });

  it("keeps probing while the shape is younger than the minimum window", async () => {
    const { handler, detectionRepository, probeJobService } = setup({
      report: createReport({ verdict: "clean" }),
      behaviouralEnforcement: true,
      deploymentEvidence: createShapeHistory([1, 3, 5])
    });

    await handler.handle(PAYLOAD);

    expect(detectionRepository.create).not.toHaveBeenCalled();
    expect(probeJobService.scheduleNext).toHaveBeenCalledWith(PAYLOAD);
  });

  it("records nothing from a repeated shape while behavioural enforcement is off", async () => {
    const { handler, detectionRepository, evidenceRepository } = setup({
      report: createReport({ verdict: "clean" }),
      deploymentEvidence: createShapeHistory([10, 130, 250])
    });

    await handler.handle(PAYLOAD);

    expect(evidenceRepository.findRecentForDeployment).not.toHaveBeenCalled();
    expect(detectionRepository.create).not.toHaveBeenCalled();
  });

  it("stops after the last allowed attempt", async () => {
    const { handler, probeJobService } = setup({ report: createReport({ verdict: "clean" }), maxAttempts: 2 });

    await handler.handle(PAYLOAD);

    expect(probeJobService.scheduleNext).not.toHaveBeenCalled();
  });

  function createReport(overrides: Partial<ProbeReport>): ProbeReport {
    return {
      verdict: "clean",
      signals: [{ bucket: "soft", category: "pool-port", source: "shell", service: "ssh", snippet: "pool:3333" }],
      excerpt: "[soft/pool-port] shell:ssh: pool:3333",
      probeStatus: "probed",
      leases: [
        {
          provider: "akash1provider",
          hostUri: "https://provider.example",
          gseq: 1,
          oseq: 1,
          services: ["ssh"],
          shellStatuses: ["completed"],
          logStatus: "completed"
        }
      ],
      shellEvidence: [{ service: "ssh", provider: "akash1provider", status: "completed", evidence: "--accel\naccel: unavailable" }],
      unreadableGpuServices: [],
      ...overrides
    };
  }

  it("stops probing a deployment that already carries a confirmed detection", async () => {
    const { handler, probeService, probeJobService, logger } = setup({ existingDetection: true });

    await handler.handle(PAYLOAD);

    expect(probeService.probe).not.toHaveBeenCalled();
    expect(probeJobService.scheduleNext).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ event: "TRIAL_WORKLOAD_PROBE_FINISHED", reason: "ALREADY_DETECTED", detectionId: "detection-0" })
    );
  });

  it("declares no permissions for its execution", () => {
    const { handler } = setup({});

    expect(handler.requiresPermission()).toEqual([]);
  });

  it("re-queues the wipe for an already confirmed deployment instead of probing it again", async () => {
    const { handler, wallet, probeService, jobQueueService } = setup({ existingDetection: true, enforcementMode: "enforce" });

    await handler.handle(PAYLOAD);

    expect(probeService.probe).not.toHaveBeenCalled();
    expect(jobQueueService.enqueue).toHaveBeenCalledWith(new EnforceTrialAbuse({ walletId: wallet.id, detectionId: "detection-0" }), {
      singletonKey: `enforceTrialAbuse.${wallet.id}`
    });
  });

  it("re-queues the wipe for a behavioural detection whose wipe never queued, whatever the next probe would see", async () => {
    const { handler, wallet, probeService, probeJobService, detectionRepository, jobQueueService, logger } = setup({
      existingBehaviouralDetection: true,
      enforcementMode: "enforce",
      unreadableGpuServiceMode: "enforce",
      report: createReport({})
    });

    await handler.handle(PAYLOAD);

    expect(probeService.probe).not.toHaveBeenCalled();
    expect(detectionRepository.create).not.toHaveBeenCalled();
    expect(probeJobService.scheduleNext).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ event: "TRIAL_WORKLOAD_PROBE_FINISHED", reason: "ALREADY_DETECTED", detectionId: "detection-2" })
    );
    expect(jobQueueService.enqueue).toHaveBeenCalledWith(new EnforceTrialAbuse({ walletId: wallet.id, detectionId: "detection-2" }), {
      singletonKey: `enforceTrialAbuse.${wallet.id}`
    });
  });

  it("resumes the hard detection when the deployment carries both kinds", async () => {
    const { handler, wallet, jobQueueService } = setup({ existingDetection: true, existingBehaviouralDetection: true, enforcementMode: "enforce" });

    await handler.handle(PAYLOAD);

    expect(jobQueueService.enqueue).toHaveBeenCalledWith(new EnforceTrialAbuse({ walletId: wallet.id, detectionId: "detection-0" }), {
      singletonKey: `enforceTrialAbuse.${wallet.id}`
    });
  });

  describe("a gpu service the probe cannot open", () => {
    it("only logs the would-be detection in report mode and keeps probing", async () => {
      const { handler, wallet, detectionRepository, jobQueueService, probeJobService, logger } = setup({
        report: createReport({ unreadableGpuServices: ["llmt"] }),
        enforcementMode: "enforce",
        deploymentEvidence: createUnreadableHistory([5, 20])
      });

      await handler.handle(PAYLOAD);

      expect(logger.info).toHaveBeenCalledWith({
        event: "TRIAL_WORKLOAD_UNREADABLE_GPU_SERVICE_DRY_RUN",
        job: "ProbeTrialDeployment",
        walletId: PAYLOAD.walletId,
        dseq: PAYLOAD.dseq,
        attempt: PAYLOAD.attempt,
        userId: wallet.userId,
        service: "llmt",
        provider: "akash1provider",
        probes: 2
      });
      expect(detectionRepository.create).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(probeJobService.scheduleNext).toHaveBeenCalledWith(PAYLOAD);
    });

    it("records a detection and queues the wipe in enforce mode", async () => {
      const { handler, wallet, detectionRepository, jobQueueService, probeJobService, instrumentation, logger } = setup({
        report: createReport({ unreadableGpuServices: ["llmt"] }),
        enforcementMode: "enforce",
        unreadableGpuServiceMode: "enforce",
        deploymentEvidence: createUnreadableHistory([5, 20])
      });

      await handler.handle(PAYLOAD);

      expect(detectionRepository.create).toHaveBeenCalledWith({
        userId: wallet.userId,
        walletId: wallet.id,
        dseq: PAYLOAD.dseq,
        provider: "akash1provider",
        verdict: "behavioural",
        probeStatus: "probed",
        signals: createReport({}).signals,
        evidenceExcerpt: "[unreadable-gpu-service] service:llmt provider:akash1provider probes:2\n[soft/pool-port] shell:ssh: pool:3333"
      });
      expect(instrumentation.recordDetection).toHaveBeenCalledWith("behavioural");
      expect(logger.warn).toHaveBeenCalledWith({
        event: "TRIAL_WORKLOAD_UNREADABLE_GPU_SERVICE_CONFIRMED",
        job: "ProbeTrialDeployment",
        walletId: PAYLOAD.walletId,
        dseq: PAYLOAD.dseq,
        attempt: PAYLOAD.attempt,
        userId: wallet.userId,
        service: "llmt",
        provider: "akash1provider",
        probes: 2,
        detectionId: "detection-1"
      });
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new EnforceTrialAbuse({ walletId: wallet.id, detectionId: "detection-1" }), {
        singletonKey: `enforceTrialAbuse.${wallet.id}`
      });
      expect(probeJobService.scheduleNext).not.toHaveBeenCalled();
    });

    it("names every provider the deployment was probed on in the detection", async () => {
      const report = createReport({ unreadableGpuServices: ["llmt"] });
      const { handler, detectionRepository } = setup({
        report: { ...report, leases: [report.leases[0], { ...report.leases[0], provider: "akash1second" }] },
        unreadableGpuServiceMode: "enforce",
        deploymentEvidence: createUnreadableHistory([5, 20])
      });

      await handler.handle(PAYLOAD);

      expect(detectionRepository.create).toHaveBeenCalledWith(expect.objectContaining({ provider: "akash1provider,akash1second" }));
    });

    it("only records the detection while enforcement is in detect mode", async () => {
      const { handler, detectionRepository, jobQueueService, probeJobService, logger } = setup({
        report: createReport({ unreadableGpuServices: ["llmt"] }),
        unreadableGpuServiceMode: "enforce",
        deploymentEvidence: createUnreadableHistory([5, 20])
      });

      await handler.handle(PAYLOAD);

      expect(detectionRepository.create).toHaveBeenCalledWith(expect.objectContaining({ verdict: "behavioural" }));
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "TRIAL_WORKLOAD_ABUSE_ENFORCEMENT_DEFERRED", detectionId: "detection-1" }));
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(probeJobService.scheduleNext).not.toHaveBeenCalled();
    });

    it("keeps probing while the service has been unreadable on fewer probes than required", async () => {
      const { handler, detectionRepository, probeJobService, logger } = setup({
        report: createReport({ unreadableGpuServices: ["llmt"] }),
        unreadableGpuServiceMode: "enforce",
        unreadableGpuServiceMinProbes: 3,
        deploymentEvidence: createUnreadableHistory([5, 20])
      });

      await handler.handle(PAYLOAD);

      expect(detectionRepository.create).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: "TRIAL_WORKLOAD_UNREADABLE_GPU_SERVICE_CONFIRMED" }));
      expect(probeJobService.scheduleNext).toHaveBeenCalledWith(PAYLOAD);
    });

    it("reads back the deployment's evidence from the start of the probe schedule", async () => {
      const { handler, wallet, evidenceRepository } = setup({
        report: createReport({ unreadableGpuServices: ["llmt"] }),
        probeIntervalMinutes: 60,
        maxAttempts: 5,
        now: new Date("2026-11-29T12:00:00.000Z")
      });

      await handler.handle(PAYLOAD);

      expect(evidenceRepository.findRecentForDeployment).toHaveBeenCalledWith({
        walletId: wallet.id,
        dseq: PAYLOAD.dseq,
        since: new Date("2026-11-29T07:00:00.000Z")
      });
    });

    it("reads no evidence when every gpu service opened or the rule is off", async () => {
      const readable = setup({ report: createReport({}), unreadableGpuServiceMode: "enforce" });
      const off = setup({ report: createReport({ unreadableGpuServices: ["llmt"] }), unreadableGpuServiceMode: "off" });

      await readable.handler.handle(PAYLOAD);
      await off.handler.handle(PAYLOAD);

      expect(readable.evidenceRepository.findRecentForDeployment).not.toHaveBeenCalled();
      expect(off.evidenceRepository.findRecentForDeployment).not.toHaveBeenCalled();
    });
  });

  describe("a service dialling remote-login ports on many hosts", () => {
    it("only logs the would-be detection in report mode and keeps probing", async () => {
      const { handler, wallet, detectionRepository, jobQueueService, probeJobService, logger } = setup({
        enforcementMode: "enforce",
        evidenceRows: [createScanRow({ port: 22, hosts: 3 })]
      });

      await handler.handle(PAYLOAD);

      expect(logger.info).toHaveBeenCalledWith({
        event: "TRIAL_WORKLOAD_OUTBOUND_SCAN_DRY_RUN",
        job: "ProbeTrialDeployment",
        walletId: PAYLOAD.walletId,
        dseq: PAYLOAD.dseq,
        attempt: PAYLOAD.attempt,
        userId: wallet.userId,
        service: "web",
        provider: "akash1provider",
        port: 22,
        hosts: 3
      });
      expect(detectionRepository.create).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(probeJobService.scheduleNext).toHaveBeenCalledWith(PAYLOAD);
    });

    it("records a detection and queues the wipe in enforce mode", async () => {
      const { handler, wallet, detectionRepository, jobQueueService, probeJobService, instrumentation, logger } = setup({
        enforcementMode: "enforce",
        outboundScanMode: "enforce",
        evidenceRows: [createScanRow({ port: 22, hosts: 4 })]
      });

      await handler.handle(PAYLOAD);

      expect(detectionRepository.create).toHaveBeenCalledWith({
        userId: wallet.userId,
        walletId: wallet.id,
        dseq: PAYLOAD.dseq,
        provider: "akash1provider",
        verdict: "behavioural",
        probeStatus: "probed",
        signals: createReport({}).signals,
        evidenceExcerpt: "[outbound-scan] service:web provider:akash1provider port:22 hosts:4\n[soft/pool-port] shell:ssh: pool:3333"
      });
      expect(instrumentation.recordDetection).toHaveBeenCalledWith("behavioural");
      expect(logger.warn).toHaveBeenCalledWith({
        event: "TRIAL_WORKLOAD_OUTBOUND_SCAN_CONFIRMED",
        job: "ProbeTrialDeployment",
        walletId: PAYLOAD.walletId,
        dseq: PAYLOAD.dseq,
        attempt: PAYLOAD.attempt,
        userId: wallet.userId,
        service: "web",
        provider: "akash1provider",
        port: 22,
        hosts: 4,
        detectionId: "detection-1"
      });
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new EnforceTrialAbuse({ walletId: wallet.id, detectionId: "detection-1" }), {
        singletonKey: `enforceTrialAbuse.${wallet.id}`
      });
      expect(probeJobService.scheduleNext).not.toHaveBeenCalled();
    });

    it("only records the detection while enforcement is in detect mode", async () => {
      const { handler, detectionRepository, jobQueueService, probeJobService, logger } = setup({
        outboundScanMode: "enforce",
        evidenceRows: [createScanRow({ port: 22, hosts: 3 })]
      });

      await handler.handle(PAYLOAD);

      expect(detectionRepository.create).toHaveBeenCalledWith(expect.objectContaining({ verdict: "behavioural" }));
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "TRIAL_WORKLOAD_ABUSE_ENFORCEMENT_DEFERRED", detectionId: "detection-1" }));
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(probeJobService.scheduleNext).not.toHaveBeenCalled();
    });

    it("keeps probing a service that dialled fewer hosts than required", async () => {
      const { handler, detectionRepository, probeJobService, logger } = setup({
        outboundScanMode: "enforce",
        outboundScanMinHosts: 4,
        evidenceRows: [createScanRow({ port: 22, hosts: 3 })]
      });

      await handler.handle(PAYLOAD);

      expect(detectionRepository.create).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: "TRIAL_WORKLOAD_OUTBOUND_SCAN_CONFIRMED" }));
      expect(probeJobService.scheduleNext).toHaveBeenCalledWith(PAYLOAD);
    });

    it("watches only the configured ports", async () => {
      const watched = setup({ outboundScanMode: "enforce", outboundScanPorts: [3389], evidenceRows: [createScanRow({ port: 3389, hosts: 3 })] });
      const unwatched = setup({ outboundScanMode: "enforce", outboundScanPorts: [3389], evidenceRows: [createScanRow({ port: 22, hosts: 3 })] });

      await watched.handler.handle(PAYLOAD);
      await unwatched.handler.handle(PAYLOAD);

      expect(watched.detectionRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ evidenceExcerpt: expect.stringContaining("[outbound-scan] service:web provider:akash1provider port:3389 hosts:3") })
      );
      expect(unwatched.detectionRepository.create).not.toHaveBeenCalled();
    });

    it("says nothing about a scan while the rule is off", async () => {
      const { handler, detectionRepository, probeJobService, logger } = setup({
        outboundScanMode: "off",
        evidenceRows: [createScanRow({ port: 22, hosts: 3 })]
      });

      await handler.handle(PAYLOAD);

      expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "TRIAL_WORKLOAD_OUTBOUND_SCAN_DRY_RUN" }));
      expect(detectionRepository.create).not.toHaveBeenCalled();
      expect(probeJobService.scheduleNext).toHaveBeenCalledWith(PAYLOAD);
    });

    it("settles a scan before reading back the history the repeated shape needs", async () => {
      const { handler, detectionRepository, evidenceRepository } = setup({
        outboundScanMode: "enforce",
        behaviouralEnforcement: true,
        evidenceRows: [createScanRow({ port: 22, hosts: 3 })],
        deploymentEvidence: createShapeHistory([0, 130, 250])
      });

      await handler.handle(PAYLOAD);

      expect(detectionRepository.create).toHaveBeenCalledTimes(1);
      expect(detectionRepository.create).toHaveBeenCalledWith(expect.objectContaining({ evidenceExcerpt: expect.stringMatching(/^\[outbound-scan\]/) }));
      expect(evidenceRepository.findRecentForDeployment).not.toHaveBeenCalled();
    });
  });

  function createScanRow(input: { port: number; hosts: number }) {
    return mock<WorkloadProbeEvidenceOutput>({
      service: "web",
      provider: "akash1provider",
      netShape: {
        listenPorts: [],
        connections: Array.from({ length: input.hosts }, (_, index) => ({
          localPort: 40_000 + index,
          remoteIp: `198.51.100.${index + 1}`,
          remotePort: input.port,
          count: 1,
          state: "connecting" as const
        }))
      }
    });
  }

  function createUnreadableHistory(minutesAgo: number[]) {
    return minutesAgo.map(minutes =>
      mock<WorkloadProbeEvidenceOutput>({
        service: "llmt",
        provider: "akash1provider",
        shellStatus: "shell_unavailable",
        createdAt: new Date(Date.now() - minutes * 60_000)
      })
    );
  }

  function createShapeHistory(minutesAgo: number[]) {
    return minutesAgo.map(minutes =>
      mock<WorkloadProbeEvidenceOutput>({
        service: "web",
        provider: "akash1provider",
        shellStatus: "completed",
        createdAt: new Date(Date.now() - minutes * 60_000),
        behaviouralFindings: [
          { signal: "accel_without_artifacts", detail: {} },
          { signal: "network_isolated", detail: {} }
        ]
      })
    );
  }

  function setup(input: {
    enabled?: boolean;
    wallet?: ReturnType<typeof createUserWallet> | null;
    report?: ProbeReport;
    maxAttempts?: number;
    existingDetection?: boolean;
    existingBehaviouralDetection?: boolean;
    now?: Date;
    enforcementMode?: "detect" | "enforce";
    evidenceRows?: WorkloadProbeEvidenceOutput[];
    behaviouralFindings?: RecordedBehaviouralFindings[];
    deploymentEvidence?: WorkloadProbeEvidenceOutput[];
    behaviouralEnforcement?: boolean;
    agreementProbes?: number;
    minWindowMinutes?: number;
    probeIntervalMinutes?: number;
    unreadableGpuServiceMode?: "off" | "report" | "enforce";
    unreadableGpuServiceMinProbes?: number;
    outboundScanMode?: "off" | "report" | "enforce";
    outboundScanPorts?: number[];
    outboundScanMinHosts?: number;
  }) {
    if (input.now) vi.useFakeTimers({ now: input.now, toFake: ["Date"] });
    else vi.useRealTimers();

    const wallet = input.wallet === undefined ? createUserWallet({ isTrialing: true }) : input.wallet;
    const userWalletRepository = mock<UserWalletRepository>();
    userWalletRepository.findById.mockResolvedValue(wallet ?? undefined);
    const probeService = mock<TrialWorkloadProbeService>();
    probeService.probe.mockResolvedValue(input.report ?? createReport({}));
    const probeJobService = mock<TrialWorkloadProbeJobService>();
    const detectionRepository = mock<WorkloadAbuseDetectionRepository>();
    detectionRepository.create.mockResolvedValue(mock<WorkloadAbuseDetectionOutput>({ id: "detection-1" }));
    const hardDetection = mock<WorkloadAbuseDetectionOutput>({ id: "detection-0" });
    const behaviouralDetection = mock<WorkloadAbuseDetectionOutput>({ id: "detection-2" });
    detectionRepository.findOneBy.mockImplementation(async query => {
      if (query?.verdict === "hard") return input.existingDetection ? hardDetection : undefined;
      if (query?.verdict === "behavioural") return input.existingBehaviouralDetection ? behaviouralDetection : undefined;
      return undefined;
    });
    const evidenceRepository = mock<WorkloadProbeEvidenceRepository>();
    evidenceRepository.findRecentForDeployment.mockResolvedValue(input.deploymentEvidence ?? []);
    const probeEvidenceService = mock<ProbeEvidenceService>();
    probeEvidenceService.recordEvidence.mockImplementation(
      async ({ shellEvidence }) =>
        input.evidenceRows ?? shellEvidence.map(entry => mock<WorkloadProbeEvidenceOutput>({ service: entry.service, netShape: null }))
    );
    probeEvidenceService.recordBehaviouralFindings.mockResolvedValue(input.behaviouralFindings ?? []);
    const instrumentation = mock<WorkloadAbuseInstrumentationService>();
    const config = mockConfigService<WorkloadAbuseConfigService>({
      WORKLOAD_ABUSE_PROBE_ENABLED: input.enabled ?? true,
      WORKLOAD_ABUSE_PROBE_MAX_PER_DEPLOYMENT: input.maxAttempts ?? 30,
      WORKLOAD_ABUSE_ENFORCEMENT_MODE: input.enforcementMode ?? "detect",
      WORKLOAD_ABUSE_BEHAVIOURAL_ENFORCEMENT_ENABLED: input.behaviouralEnforcement ?? false,
      WORKLOAD_ABUSE_BEHAVIOURAL_AGREEMENT_PROBES: input.agreementProbes ?? 3,
      WORKLOAD_ABUSE_BEHAVIOURAL_MIN_WINDOW_MINUTES: input.minWindowMinutes ?? 120,
      WORKLOAD_ABUSE_PROBE_INTERVAL_MIN: input.probeIntervalMinutes ?? 60,
      WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MODE: input.unreadableGpuServiceMode ?? "report",
      WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MIN_PROBES: input.unreadableGpuServiceMinProbes ?? 2,
      WORKLOAD_ABUSE_OUTBOUND_SCAN_MODE: input.outboundScanMode ?? "report",
      WORKLOAD_ABUSE_OUTBOUND_SCAN_PORTS: input.outboundScanPorts ?? [22],
      WORKLOAD_ABUSE_OUTBOUND_SCAN_MIN_HOSTS: input.outboundScanMinHosts ?? 3
    });
    const jobQueueService = mock<JobQueueService>();
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const handler = new ProbeTrialDeploymentHandler(
      userWalletRepository,
      probeService,
      probeJobService,
      detectionRepository,
      evidenceRepository,
      probeEvidenceService,
      instrumentation,
      config,
      jobQueueService,
      createLogger
    );

    return {
      handler,
      wallet: wallet!,
      userWalletRepository,
      probeService,
      probeJobService,
      detectionRepository,
      evidenceRepository,
      probeEvidenceService,
      instrumentation,
      jobQueueService,
      logger
    };
  }
});
