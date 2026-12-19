import { inject, singleton } from "tsyringe";

import { type CreateLogger, JobQueueService, LOGGER_FACTORY, TxService } from "@src/core";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { SanctionedRegionAccess } from "@src/user/model-schemas/account-status-event/account-status-event.schema";
import type { UserOutput } from "@src/user/repositories/user/user.repository";
import { AccountStatusService } from "@src/user/services/account-status/account-status.service";
import {
  ALERT_SANCTIONED_REGION_ACCESS_RETRY_OPTIONS,
  AlertSanctionedRegionAccess,
  alertSanctionedRegionAccessKeyFor,
  REPORTED_SANCTIONED_REGION_ALERT_THROTTLE_SECONDS
} from "@src/user/services/sanctioned-region-alert/sanctioned-region-alert.job";
import { UserConfigService } from "@src/user/services/user-config/user-config.service";

type ScreenedUser = Pick<UserOutput, "id" | "accountStatus">;

/** Shown to the user, so it must not say what triggered the review. */
export const SANCTIONED_REGION_REVIEW_USER_REASON = "Your account is under review.";

@singleton()
export class SanctionedRegionScreeningService {
  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly accountStatusService: AccountStatusService,
    private readonly jobQueueService: JobQueueService,
    private readonly txService: TxService,
    private readonly executionContextService: ExecutionContextService,
    private readonly config: UserConfigService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: SanctionedRegionScreeningService.name });
  }

  /** Returns the user with the status read under lock when it screened as sanctioned, so a caller's own status check refuses the request it is serving. */
  async screen<T extends ScreenedUser>(user: T, checkpoint: SanctionedRegionAccess["checkpoint"]): Promise<T> {
    const mode = this.config.get("SANCTIONED_REGION_SCREENING_MODE");

    if (mode === "off") return user;

    const access = this.#findSanctionedAccess(checkpoint);

    if (!access) return user;

    this.logger.warn({ event: "SANCTIONED_REGION_ACCESS_DETECTED", userId: user.id, mode, accountStatus: user.accountStatus, ...access });

    if (user.accountStatus !== "active") return user;

    if (mode === "report") {
      await this.#alert(user.id, access, "reported");
      return user;
    }

    const suspension = await this.txService.transaction(async () => {
      const result = await this.accountStatusService.suspendAsSystem({
        userId: user.id,
        userReason: SANCTIONED_REGION_REVIEW_USER_REASON,
        internalNote: internalNoteFor(access),
        options: { closeDeployments: true, sanctionedRegionAccess: access }
      });

      if (result?.event) await this.#alert(user.id, access, "suspended");

      return result;
    });

    return suspension ? { ...user, accountStatus: suspension.accountStatus } : user;
  }

  #findSanctionedAccess(checkpoint: SanctionedRegionAccess["checkpoint"]): SanctionedRegionAccess | undefined {
    if (!this.executionContextService.hasContext()) return undefined;

    const clientInfo = this.executionContextService.get("HTTP_CONTEXT")?.var.clientInfo;
    const countryCode = clientInfo?.location.countryCode;

    if (!countryCode) return undefined;

    const regionCode = clientInfo.location.regionCode ?? null;
    const matchedCode = this.#matchSanctionedCode(countryCode, regionCode);

    if (!matchedCode) return undefined;

    return { ip: clientInfo.ip || null, countryCode, regionCode, matchedCode, checkpoint };
  }

  #matchSanctionedCode(countryCode: string, regionCode: string | null): string | undefined {
    if (this.config.get("SANCTIONED_COUNTRY_CODES").includes(countryCode)) return countryCode;

    const subdivisionCode = `${countryCode}-${regionCode}`;

    if (regionCode && this.config.get("SANCTIONED_SUBDIVISION_CODES").includes(subdivisionCode)) return subdivisionCode;
  }

  async #alert(userId: string, access: SanctionedRegionAccess, outcome: "suspended" | "reported"): Promise<void> {
    await this.jobQueueService.enqueue(new AlertSanctionedRegionAccess({ userId, access, outcome, detectedAt: new Date().toISOString() }), {
      singletonKey: alertSanctionedRegionAccessKeyFor(userId),
      ...(outcome === "reported" && { singletonSeconds: REPORTED_SANCTIONED_REGION_ALERT_THROTTLE_SECONDS }),
      ...ALERT_SANCTIONED_REGION_ACCESS_RETRY_OPTIONS
    });
  }
}

function internalNoteFor(access: SanctionedRegionAccess): string {
  return `Suspended automatically at ${access.checkpoint.replace("_", "-")} from sanctioned region ${access.matchedCode} (IP ${access.ip ?? "unknown"}). Hold refunds until cleared.`;
}
