import { singleton } from "tsyringe";

import type { ActivityOutput } from "@src/activity/repositories/activity/activity.repository";
import { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import { UNMATCHED_LEASE_ERRORS } from "@src/deployment/utils/lease-activity/lease-activity";

/** Where a lease that did not come up stopped: Console's provider pick, the lease on chain, reaching the provider, or the provider taking the manifest. */
export type LeaseFailureStage = "match" | "lease" | "provider" | "manifest";

const FAILURE_STAGES_BY_ERROR_CODE: Record<string, LeaseFailureStage> = {
  ...Object.fromEntries(Object.values(UNMATCHED_LEASE_ERRORS).map(({ code }) => [code, "match"])),
  provider_unreachable: "provider",
  manifest_not_delivered: "provider",
  provider_manifest_invalid: "manifest",
  provider_manifest_version_stale: "manifest",
  lease_closed_before_manifest: "manifest"
};

/** Reports every lease outcome from the api, since a browser that closed or blocks analytics before its lease settled never reports how it ended. */
@singleton()
export class LeaseOutcomeAnalyticsService {
  constructor(private readonly analyticsService: AnalyticsService) {}

  track({ id, userId, type, status, meta }: Pick<ActivityOutput, "id" | "userId" | "type" | "status" | "meta">): void {
    if (type !== "lease_create") return;

    const { dseq, providers, error } = meta;
    const properties = { category: "deployments", dseq, providers };

    if (status === "succeeded") {
      this.analyticsService.track(userId, "lease_created", properties, { insertId: `lease_created:${id}` });
    } else if (status === "failed") {
      this.analyticsService.track(
        userId,
        "lease_create_failed",
        { ...properties, errorCode: error?.code, failureStage: failureStageOf(error?.code) },
        { insertId: `lease_create_failed:${id}` }
      );
    }
  }
}

function failureStageOf(errorCode: string | undefined): LeaseFailureStage {
  return (errorCode && FAILURE_STAGES_BY_ERROR_CODE[errorCode]) || "lease";
}
