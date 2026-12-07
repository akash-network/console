import { differenceInDays } from "date-fns";

export interface DepositGrant {
  grantee: string;
  height: number;
  grantedAt: Date;
  expiresAt?: Date;
  /** What the wallet may still spend once the grant lands, in the smallest unit of the grant's denom. */
  limit?: string;
}

export interface TrialPeriod {
  firstHeight: number;
  endHeight?: number;
}

/** A trial grant expires within weeks, while a paid one runs for ten years or never expires. */
const MAX_TRIAL_GRANT_DAYS = 400;

/** Expects the grants oldest first: a wallet is on its trial from its first grant, when that is a trial grant, until its first payment. */
export function findTrialPeriods(grants: DepositGrant[]): Map<string, TrialPeriod> {
  const periods = new Map<string, TrialPeriod>();
  const neverOnTrial = new Set<string>();
  const previousLimits = new Map<string, string | undefined>();

  for (const grant of grants) {
    const period = periods.get(grant.grantee);

    if (period) {
      if (isPayment(grant, previousLimits.get(grant.grantee))) period.endHeight ??= grant.height;
      previousLimits.set(grant.grantee, grant.limit);
    } else if (isTrialGrant(grant)) {
      if (!neverOnTrial.has(grant.grantee)) {
        periods.set(grant.grantee, { firstHeight: grant.height });
        previousLimits.set(grant.grantee, grant.limit);
      }
    } else {
      neverOnTrial.add(grant.grantee);
    }
  }

  return periods;
}

/** The last height of the range the wallet was still on its trial at, or nothing when it was not on its trial anywhere in the range. */
export function findLastTrialHeightBetween(period: TrialPeriod | undefined, heights: { firstHeight: number; lastHeight: number }): number | undefined {
  if (!period || period.firstHeight > heights.lastHeight) return undefined;
  if (period.endHeight === undefined) return heights.lastHeight;

  return period.endHeight > heights.firstHeight ? Math.min(period.endHeight - 1, heights.lastHeight) : undefined;
}

function isTrialGrant(grant: DepositGrant): boolean {
  return !!grant.expiresAt && differenceInDays(grant.expiresAt, grant.grantedAt) <= MAX_TRIAL_GRANT_DAYS;
}

/** A paid grant that repeats the limit before it re-issues the same credit, as the switch to ACT did for every wallet, so no payment landed. */
function isPayment(grant: DepositGrant, previousLimit: string | undefined): boolean {
  return !isTrialGrant(grant) && (grant.limit === undefined || grant.limit !== previousLimit);
}
