import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import { UNMATCHED_LEASE_ERRORS } from "@src/deployment/utils/lease-activity/lease-activity";
import { LeaseOutcomeAnalyticsService } from "./lease-outcome-analytics.service";

import { createActivity } from "@test/seeders/activity.seeder";

describe(LeaseOutcomeAnalyticsService.name, () => {
  describe("track", () => {
    it("reports a lease that came up under the member who asked for it", () => {
      const { service, analyticsService } = setup();
      const activity = createActivity({ type: "lease_create", status: "succeeded", meta: { dseq: "123", providers: ["akash1provider"] } });

      service.track(activity);

      expect(analyticsService.track).toHaveBeenCalledWith(
        activity.userId,
        "lease_created",
        { category: "deployments", dseq: "123", providers: ["akash1provider"] },
        { insertId: `lease_created:${activity.id}` }
      );
    });

    it("reports a lease that failed with its error code and the stage it stopped at", () => {
      const { service, analyticsService } = setup();
      const activity = createActivity({
        type: "lease_create",
        status: "failed",
        meta: { dseq: "123", providers: ["akash1provider"], error: { code: "manifest_not_delivered", message: "Provider is temporarily unavailable" } }
      });

      service.track(activity);

      expect(analyticsService.track).toHaveBeenCalledWith(
        activity.userId,
        "lease_create_failed",
        { category: "deployments", dseq: "123", providers: ["akash1provider"], errorCode: "manifest_not_delivered", failureStage: "provider" },
        { insertId: `lease_create_failed:${activity.id}` }
      );
    });

    it.each([
      ...Object.values(UNMATCHED_LEASE_ERRORS).map(({ code }) => [code, "match"] as const),
      ["provider_unreachable", "provider"],
      ["manifest_not_delivered", "provider"],
      ["provider_manifest_invalid", "manifest"],
      ["provider_manifest_version_stale", "manifest"],
      ["lease_closed_before_manifest", "manifest"],
      ["lease_not_created", "lease"],
      ["bid_closed", "lease"],
      ["insufficient_balance", "lease"]
    ] as const)("places a failure with code %s at the %s stage", (code, failureStage) => {
      const { service, analyticsService } = setup();

      service.track(createActivity({ type: "lease_create", status: "failed", meta: { dseq: "123", error: { code, message: "failed" } } }));

      expect(analyticsService.track).toHaveBeenCalledWith(
        expect.any(String),
        "lease_create_failed",
        expect.objectContaining({ errorCode: code, failureStage }),
        expect.any(Object)
      );
    });

    it("places a failure without an error code at the lease stage", () => {
      const { service, analyticsService } = setup();

      service.track(createActivity({ type: "lease_create", status: "failed", meta: { dseq: "123" } }));

      expect(analyticsService.track).toHaveBeenCalledWith(
        expect.any(String),
        "lease_create_failed",
        expect.objectContaining({ errorCode: undefined, failureStage: "lease" }),
        expect.any(Object)
      );
    });

    it("reports nothing for a lease still in progress", () => {
      const { service, analyticsService } = setup();

      service.track(createActivity({ type: "lease_create", status: "pending" }));

      expect(analyticsService.track).not.toHaveBeenCalled();
    });

    it("reports nothing for an activity other than a lease", () => {
      const { service, analyticsService } = setup();

      service.track(createActivity({ type: "deployment_create", status: "failed" }));

      expect(analyticsService.track).not.toHaveBeenCalled();
    });
  });

  function setup() {
    const analyticsService = mock<AnalyticsService>();
    const service = new LeaseOutcomeAnalyticsService(analyticsService);

    return { service, analyticsService };
  }
});
