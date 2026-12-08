import { differenceInDays } from "date-fns";

export interface DepositGrant {
  granter: string;
  grantee: string;
  height: number;
  grantedAt: Date;
  expiresAt?: Date;
  /** What the wallet may still spend once the grant lands: the amount and denom of every coin of its limit. */
  limit?: string;
}

export interface TrialPeriod {
  firstHeight: number;
  endHeight?: number;
}

export interface RepeatedLimitGrant {
  grant: DepositGrant;
  previousHeight: number;
}

/** A trial grant expires within weeks, while a paid one runs for ten years or never expires. */
const MAX_TRIAL_GRANT_DAYS = 400;

/** Expects the grants oldest first: a wallet is on its trial from its first grant, when that is a trial grant, until its first paid grant that is not a reissued one. */
export function findTrialPeriods(grants: DepositGrant[], reissuedGrants: ReadonlySet<DepositGrant> = new Set()): Map<string, TrialPeriod> {
  const periods = new Map<string, TrialPeriod>();
  const neverOnTrial = new Set<string>();

  for (const grant of grants) {
    const period = periods.get(grant.grantee);

    if (period) {
      if (!isTrialGrant(grant) && !reissuedGrants.has(grant)) period.endHeight ??= grant.height;
    } else if (isTrialGrant(grant)) {
      if (!neverOnTrial.has(grant.grantee)) periods.set(grant.grantee, { firstHeight: grant.height });
    } else {
      neverOnTrial.add(grant.grantee);
    }
  }

  return periods;
}

/** Expects the grants oldest first: a paid grant that repeats the limit its granter last gave the wallet adds no credit only if the wallet spent none of that limit in between, which the caller has to check. */
export function findRepeatedLimitGrants(grants: DepositGrant[]): RepeatedLimitGrant[] {
  const previousGrantsOfGranter = new Map<string, DepositGrant>();
  const repeatedLimitGrants: RepeatedLimitGrant[] = [];

  for (const grant of grants) {
    const granterAndGrantee = `${grant.granter}:${grant.grantee}`;
    const previous = previousGrantsOfGranter.get(granterAndGrantee);

    if (previous && !isTrialGrant(grant) && repeatsRunningLimitOf(previous, grant)) repeatedLimitGrants.push({ grant, previousHeight: previous.height });
    previousGrantsOfGranter.set(granterAndGrantee, grant);
  }

  return repeatedLimitGrants;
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

/** A grant that had expired left the wallet nothing, so the same limit granted after it is new credit. */
function repeatsRunningLimitOf(previous: DepositGrant, grant: DepositGrant): boolean {
  const wasStillRunning = !previous.expiresAt || previous.expiresAt > grant.grantedAt;

  return grant.limit !== undefined && grant.limit === previous.limit && wasStillRunning;
}
