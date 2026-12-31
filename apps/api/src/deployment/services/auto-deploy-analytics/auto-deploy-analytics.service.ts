import { singleton } from "tsyringe";

import type { NewActivity } from "@src/activity/model-schemas";
import { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import type { OneClickPick } from "@src/deployment/services/create-lease/create-lease.job";
import type { UnmatchedLeaseReason } from "@src/deployment/utils/lease-activity/lease-activity";

type DeployKey = { userId: string; dseq: string };

type RematchedDeploy = DeployKey & { excludedProviders: string[] };

type UnmatchedDeploy = DeployKey & Partial<RematchedDeploy>;

type MatchCounts = { numberOfBids?: number; numberOfCandidates?: number };

type LeaseOutcome = Pick<NewActivity, "userId" | "status" | "meta">;

/** Shares the reason names the browser's autopilot reports, so the onboarding funnel reads a failed match alike whichever side ran it. */
const MATCH_FAILURE_REASONS: Record<Exclude<UnmatchedLeaseReason, "deploymentClosed">, string> = {
  noBids: "no_bids",
  noReachableProvider: "deadline",
  failed: "error"
};

@singleton()
export class AutoDeployAnalyticsService {
  constructor(private readonly analyticsService: AnalyticsService) {}

  trackBidsReceived({ userId, dseq }: DeployKey, numberOfBids: number): void {
    this.analyticsService.track(userId, "bids_received", { category: "deployments", numberOfBids, dseq, isAutoDeploy: true });
  }

  /** Only a match run again has providers to name, the ones whose lease already failed this deploy. */
  trackUnmatched({ userId, dseq, excludedProviders }: UnmatchedDeploy, reason: UnmatchedLeaseReason, counts: MatchCounts = {}): void {
    if (reason === "deploymentClosed") {
      this.analyticsService.track(userId, "onboarding_match_cancelled", { category: "onboarding", dseq });
      return;
    }

    this.analyticsService.track(userId, "onboarding_match_failed", {
      category: "onboarding",
      reason: MATCH_FAILURE_REASONS[reason],
      dseq,
      ...counts,
      ...(excludedProviders?.length ? { providers: excludedProviders } : {})
    });
  }

  /** A deploy is matched again at most once, so the insert id lets a retried job report it without counting it twice. */
  trackRematched({ userId, dseq, excludedProviders }: RematchedDeploy): void {
    this.analyticsService.track(
      userId,
      "onboarding_lease_rematched",
      { category: "onboarding", dseq, providers: excludedProviders },
      { insertId: `onboarding_lease_rematched:${userId}:${dseq}` }
    );
  }

  /** A pending outcome is a lease still undecided on chain, which is reported once it settles. */
  trackLeaseOutcome(pickedBy: OneClickPick, { userId, status, meta }: LeaseOutcome): void {
    const { dseq, providers, error } = meta;

    if (status === "succeeded") {
      this.analyticsService.track(userId, "onboarding_lease_created", { category: "onboarding", dseq, providers, pickedBy });
    } else if (status === "failed") {
      this.analyticsService.track(userId, "onboarding_match_failed", {
        category: "onboarding",
        reason: "lease_failed",
        dseq,
        providers,
        errorCode: error?.code,
        pickedBy
      });
    }
  }
}
