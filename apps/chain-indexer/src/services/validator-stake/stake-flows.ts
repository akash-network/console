import type { StakeChanges } from "@src/db/schema";
import type { ValidatorReference, ValidatorStakeFlows } from "@src/http-schemas/validator-stake.schema";

export interface StakeFlowRow {
  type: (typeof StakeChanges.$inferSelect)["type"];
  otherValidator: ValidatorReference | null;
  amount: string;
}

export function toStakeFlows(rows: StakeFlowRow[]): ValidatorStakeFlows {
  const delegated = sumOf(rows, "delegate");
  const undelegated = sumOf(rows, "undelegate");
  const undelegationCancelled = sumOf(rows, "cancel_undelegation");
  const { redelegatedIn, redelegatedOut, net } = redelegationsOf(rows);

  return {
    delegated: String(delegated),
    undelegated: String(undelegated),
    undelegationCancelled: String(undelegationCancelled),
    redelegatedIn: String(redelegatedIn),
    redelegatedOut: String(redelegatedOut),
    net: String(delegated - undelegated + undelegationCancelled + net),
    validators: toValidatorFlows(rows)
  };
}

function toValidatorFlows(rows: StakeFlowRow[]): ValidatorStakeFlows["validators"] {
  const validators = new Map(rows.flatMap(({ otherValidator }) => (otherValidator ? [[otherValidator.operatorAddress, otherValidator] as const] : [])));

  return [...validators.values()]
    .map(validator => ({ validator, ...redelegationsOf(rows.filter(row => row.otherValidator?.operatorAddress === validator.operatorAddress)) }))
    .sort((a, b) => Number(b.redelegatedIn + b.redelegatedOut - a.redelegatedIn - a.redelegatedOut))
    .map(({ validator, redelegatedIn, redelegatedOut, net }) => ({
      validator,
      redelegatedIn: String(redelegatedIn),
      redelegatedOut: String(redelegatedOut),
      net: String(net)
    }));
}

function redelegationsOf(rows: StakeFlowRow[]) {
  const redelegatedIn = sumOf(rows, "redelegate_in");
  const redelegatedOut = sumOf(rows, "redelegate_out");

  return { redelegatedIn, redelegatedOut, net: redelegatedIn - redelegatedOut };
}

function sumOf(rows: StakeFlowRow[], type: StakeFlowRow["type"]): bigint {
  return rows.reduce((sum, row) => (row.type === type ? sum + BigInt(row.amount) : sum), 0n);
}
