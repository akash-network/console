import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import {
  createdLeaseActivityOf,
  failedLeaseActivityOf,
  pendingLeaseActivityOf,
  type UnmatchedLeaseReason
} from "@src/deployment/utils/lease-activity/lease-activity";
import { AutoDeployAnalyticsService } from "./auto-deploy-analytics.service";

describe(AutoDeployAnalyticsService.name, () => {
  const DEPLOY = { userId: "user-1", dseq: "100" };
  const LEASES = [
    { dseq: "100", gseq: 1, oseq: 1, provider: "akash1first" },
    { dseq: "100", gseq: 2, oseq: 1, provider: "akash1second" }
  ];

  describe("trackBidsReceived", () => {
    it("reports the first bids of an auto deploy under the browser's bids event", () => {
      const { service, analyticsService } = setup();

      service.trackBidsReceived(DEPLOY, 3);

      expect(analyticsService.track).toHaveBeenCalledWith("user-1", "bids_received", {
        category: "deployments",
        numberOfBids: 3,
        dseq: "100",
        isAutoDeploy: true
      });
    });
  });

  describe("trackUnmatched", () => {
    it.each<{ reason: UnmatchedLeaseReason; reported: string }>([
      { reason: "noBids", reported: "no_bids" },
      { reason: "noReachableProvider", reported: "deadline" },
      { reason: "failed", reported: "error" }
    ])("reports a match given up as $reason with the reason $reported", ({ reason, reported }) => {
      const { service, analyticsService } = setup();

      service.trackUnmatched(DEPLOY, reason, { numberOfBids: 2, numberOfCandidates: 1 });

      expect(analyticsService.track).toHaveBeenCalledWith("user-1", "onboarding_match_failed", {
        category: "onboarding",
        reason: reported,
        dseq: "100",
        numberOfBids: 2,
        numberOfCandidates: 1
      });
    });

    it("reports a match whose deployment was closed as cancelled rather than failed", () => {
      const { service, analyticsService } = setup();

      service.trackUnmatched(DEPLOY, "deploymentClosed");

      expect(analyticsService.track.mock.calls).toEqual([["user-1", "onboarding_match_cancelled", { category: "onboarding", dseq: "100" }]]);
    });

    it("reports a match without counts when none were taken", () => {
      const { service, analyticsService } = setup();

      service.trackUnmatched(DEPLOY, "failed");

      expect(analyticsService.track).toHaveBeenCalledWith("user-1", "onboarding_match_failed", { category: "onboarding", reason: "error", dseq: "100" });
    });

    it("names the providers whose lease already failed the deploy when the match given up was run again", () => {
      const { service, analyticsService } = setup();

      service.trackUnmatched({ ...DEPLOY, excludedProviders: ["akash1hung"] }, "noBids", { numberOfBids: 0, numberOfCandidates: 0 });

      expect(analyticsService.track).toHaveBeenCalledWith("user-1", "onboarding_match_failed", {
        category: "onboarding",
        reason: "no_bids",
        dseq: "100",
        numberOfBids: 0,
        numberOfCandidates: 0,
        providers: ["akash1hung"]
      });
    });

    it("names no providers for a match that left none out", () => {
      const { service, analyticsService } = setup();

      service.trackUnmatched({ ...DEPLOY, excludedProviders: [] }, "noBids");

      expect(analyticsService.track).toHaveBeenCalledWith("user-1", "onboarding_match_failed", { category: "onboarding", reason: "no_bids", dseq: "100" });
    });
  });

  describe("trackRematched", () => {
    it("reports a deploy matched again with the providers whose lease failed, under the property a created lease names its providers by", () => {
      const { service, analyticsService } = setup();

      service.trackRematched({ ...DEPLOY, excludedProviders: ["akash1hung"] });

      expect(analyticsService.track).toHaveBeenCalledTimes(1);
      expect(analyticsService.track).toHaveBeenCalledWith(
        "user-1",
        "onboarding_lease_rematched",
        { category: "onboarding", dseq: "100", providers: ["akash1hung"] },
        { insertId: "onboarding_lease_rematched:user-1:100" }
      );
    });
  });

  describe("trackLeaseOutcome", () => {
    it("reports a created lease with its providers and who picked them", () => {
      const { service, analyticsService } = setup();

      service.trackLeaseOutcome("console", createdLeaseActivityOf({ userId: "user-1", leases: LEASES }));

      expect(analyticsService.track).toHaveBeenCalledWith("user-1", "onboarding_lease_created", {
        category: "onboarding",
        dseq: "100",
        providers: ["akash1first", "akash1second"],
        pickedBy: "console"
      });
    });

    it("reports a failed lease as a failed match with its providers and the failure's code", () => {
      const { service, analyticsService } = setup();

      service.trackLeaseOutcome("user", failedLeaseActivityOf({ userId: "user-1", leases: LEASES }, new Error("socket hang up")));

      expect(analyticsService.track).toHaveBeenCalledWith("user-1", "onboarding_match_failed", {
        category: "onboarding",
        reason: "lease_failed",
        dseq: "100",
        providers: ["akash1first", "akash1second"],
        errorCode: "lease_create_failed",
        pickedBy: "user"
      });
    });

    it("reports nothing for a lease still pending", () => {
      const { service, analyticsService } = setup();

      service.trackLeaseOutcome("console", pendingLeaseActivityOf({ userId: "user-1", leases: LEASES }));

      expect(analyticsService.track).not.toHaveBeenCalled();
    });
  });

  function setup() {
    const analyticsService = mock<AnalyticsService>();
    const service = new AutoDeployAnalyticsService(analyticsService);

    return { service, analyticsService };
  }
});
