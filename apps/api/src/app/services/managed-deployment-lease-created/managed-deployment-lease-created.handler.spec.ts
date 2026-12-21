import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { GpuWinBackService } from "@src/billing/services/gpu-win-back/gpu-win-back.service";
import type { CreateLogger } from "@src/core";
import type { LeaseGpuDetectionJobService } from "@src/deployment/services/lease-gpu-detection-job/lease-gpu-detection-job.service";
import type { LeaseGpuOfferJobService } from "@src/deployment/services/lease-gpu-offer-job/lease-gpu-offer-job.service";
import type { TemplateUsageService } from "@src/template-marketplace/services/template-usage/template-usage.service";
import { ManagedDeploymentLeaseCreatedHandler } from "./managed-deployment-lease-created.handler";

const PAYLOAD = { walletId: 7, dseq: "12345", createdAt: "2026-09-21T10:00:00.000Z", version: 1 as const };

describe(ManagedDeploymentLeaseCreatedHandler.name, () => {
  it("asks for the lease's gpus to be read from the moment it was created", async () => {
    const { handler, gpuDetectionJobService } = setup();

    await handler.handle(PAYLOAD);

    expect(gpuDetectionJobService.scheduleInitial).toHaveBeenCalledWith({
      walletId: 7,
      dseq: "12345",
      leaseCreatedAt: new Date("2026-09-21T10:00:00.000Z")
    });
  });

  it("asks for the gpus the lease's bid offered to be recorded", async () => {
    const { handler, gpuOfferJobService } = setup();

    await handler.handle(PAYLOAD);

    expect(gpuOfferJobService.schedule).toHaveBeenCalledWith({ walletId: 7, dseq: "12345", leaseCreatedAt: "2026-09-21T10:00:00.000Z" });
  });

  it("swallows a scheduling failure, because the deployment does not depend on the read", async () => {
    const { handler, gpuDetectionJobService, logger } = setup();
    gpuDetectionJobService.scheduleInitial.mockRejectedValue(new Error("queue down"));

    await expect(handler.handle(PAYLOAD)).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "LEASE_GPU_DETECTION_SCHEDULE_FAILED", walletId: 7, dseq: "12345" }));
  });

  it("still asks for the gpus to be read when recording the offer could not be scheduled", async () => {
    const { handler, gpuDetectionJobService, gpuOfferJobService, logger } = setup();
    gpuOfferJobService.schedule.mockRejectedValue(new Error("queue down"));

    await expect(handler.handle(PAYLOAD)).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "LEASE_GPU_OFFERS_SCHEDULE_FAILED", walletId: 7, dseq: "12345" }));
    expect(gpuDetectionJobService.scheduleInitial).toHaveBeenCalled();
  });

  it("asks for the gpu win-back check of the wallet's owner from the moment the lease was created", async () => {
    const { handler, gpuWinBackService } = setup();

    await handler.handle(PAYLOAD);

    expect(gpuWinBackService.scheduleCheckAfterLease).toHaveBeenCalledWith({ walletId: 7, leaseCreatedAt: new Date("2026-09-21T10:00:00.000Z") });
  });

  it("swallows a failure to schedule the win-back check, because the deployment does not depend on it", async () => {
    const { handler, gpuWinBackService, logger } = setup();
    gpuWinBackService.scheduleCheckAfterLease.mockRejectedValue(new Error("queue down"));

    await expect(handler.handle(PAYLOAD)).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "GPU_WIN_BACK_CHECK_SCHEDULE_FAILED", walletId: 7, dseq: "12345" }));
  });

  it("still schedules the win-back check when the gpus could not be scheduled for reading", async () => {
    const { handler, gpuDetectionJobService, gpuOfferJobService, gpuWinBackService } = setup();
    gpuOfferJobService.schedule.mockRejectedValue(new Error("queue down"));
    gpuDetectionJobService.scheduleInitial.mockRejectedValue(new Error("queue down"));

    await handler.handle(PAYLOAD);

    expect(gpuWinBackService.scheduleCheckAfterLease).toHaveBeenCalled();
  });

  it("asks for the lease of a template deployment to be recorded from the moment it was created", async () => {
    const { handler, templateUsageService } = setup();

    await handler.handle(PAYLOAD);

    expect(templateUsageService.recordLeaseCreated).toHaveBeenCalledWith({
      walletId: 7,
      dseq: "12345",
      leaseCreatedAt: new Date("2026-09-21T10:00:00.000Z"),
      wasTrialing: undefined
    });
  });

  it("passes on the trial state the lease was signed with", async () => {
    const { handler, templateUsageService } = setup();

    await handler.handle({ ...PAYLOAD, isTrialing: true });

    expect(templateUsageService.recordLeaseCreated).toHaveBeenCalledWith(expect.objectContaining({ wasTrialing: true }));
  });

  it("still schedules the gpu reads when recording template usage fails", async () => {
    const { handler, gpuDetectionJobService, gpuOfferJobService, gpuWinBackService, templateUsageService, logger } = setup();
    const failure = new Error("database down");
    templateUsageService.recordLeaseCreated.mockRejectedValue(failure);

    await expect(handler.handle(PAYLOAD)).resolves.toBeUndefined();

    expect(gpuOfferJobService.schedule).toHaveBeenCalled();
    expect(gpuDetectionJobService.scheduleInitial).toHaveBeenCalled();
    expect(gpuWinBackService.scheduleCheckAfterLease).toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith({
      event: "TEMPLATE_USAGE_LEASE_RECORD_FAILED",
      domainEvent: "ManagedDeploymentLeaseCreated",
      walletId: 7,
      dseq: "12345",
      error: failure
    });
  });

  it("still records the template lease when the gpu reads and win-back check could not be scheduled", async () => {
    const { handler, gpuDetectionJobService, gpuOfferJobService, gpuWinBackService, templateUsageService } = setup();
    gpuOfferJobService.schedule.mockRejectedValue(new Error("queue down"));
    gpuDetectionJobService.scheduleInitial.mockRejectedValue(new Error("queue down"));
    gpuWinBackService.scheduleCheckAfterLease.mockRejectedValue(new Error("queue down"));

    await handler.handle(PAYLOAD);

    expect(templateUsageService.recordLeaseCreated).toHaveBeenCalled();
  });

  it("declares no permissions, because a worker carries no user", () => {
    expect(setup().handler.requiresPermission()).toEqual([]);
  });

  it("declares the exclusive policy, so a lease followed up twice schedules its gpu reads once", () => {
    expect(setup().handler.policy).toBe("exclusive");
  });

  function setup() {
    const gpuDetectionJobService = mock<LeaseGpuDetectionJobService>();
    const gpuOfferJobService = mock<LeaseGpuOfferJobService>();
    const gpuWinBackService = mock<GpuWinBackService>();
    const templateUsageService = mock<TemplateUsageService>();
    const logger = mock<ReturnType<CreateLogger>>();
    const handler = new ManagedDeploymentLeaseCreatedHandler(
      gpuDetectionJobService,
      gpuOfferJobService,
      gpuWinBackService,
      templateUsageService,
      vi.fn<CreateLogger>(() => logger)
    );

    return { handler, gpuDetectionJobService, gpuOfferJobService, gpuWinBackService, templateUsageService, logger };
  }
});
