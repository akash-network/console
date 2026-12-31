import { z } from "zod";

import type { NetworkParams } from "@src/db/schema";

const GovParamsSchema = z.object({ quorum: z.string(), threshold: z.string(), expedited_threshold: z.string(), veto_threshold: z.string() });

export interface TallyRules {
  quorum: string;
  threshold: string;
  vetoThreshold: string;
}

export function tallyRulesOf(params: NetworkParams, expedited: boolean): TallyRules | null {
  const { data: gov } = GovParamsSchema.safeParse(params.gov);

  return gov ? { quorum: gov.quorum, threshold: expedited ? gov.expedited_threshold : gov.threshold, vetoThreshold: gov.veto_threshold } : null;
}
