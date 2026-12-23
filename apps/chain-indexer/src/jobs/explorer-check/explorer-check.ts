/** One value the explorer shows that the chain does not agree with; a side that has nothing for it is null. */
export interface CheckDifference {
  subject: string;
  field: string;
  chain: string | null;
  index: string | null;
}

export type CheckOutcome =
  | { status: "compared"; height: number; compared: number; differences: CheckDifference[] }
  | { status: "skipped"; reason: "no-checkpoint" | "under-replay" | "incomplete-history" };

export interface ExplorerCheck {
  readonly name: string;
  run(signal: AbortSignal): Promise<CheckOutcome>;
}

/** The values one subject has on a side, by what each of them is. */
export type CheckedValues = Map<string, string>;

export function diffValues(subject: string, chain: CheckedValues, index: CheckedValues): CheckDifference[] {
  return [...new Set([...chain.keys(), ...index.keys()])].flatMap(field => {
    const difference = { subject, field, chain: chain.get(field) ?? null, index: index.get(field) ?? null };
    return difference.chain === difference.index ? [] : [difference];
  });
}
