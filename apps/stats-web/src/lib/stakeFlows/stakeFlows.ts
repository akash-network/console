import type { StakeChange, ValidatorStakeFlows } from "@/services/explorer-api/explorer-api.service";

export interface FlowBar {
  key: string;
  label: string;
  operatorAddress?: string;
  netUakt: number;
  /** Share of the widest bar, from 0 to 1. */
  width: number;
}

const OTHERS_KEY = "others";

/** The validators with the largest net flow; the rest share one bar at the end. */
export function toFlowBars(validators: ValidatorStakeFlows["validators"], count: number): FlowBar[] {
  const flows = validators
    .map(({ validator, net }) => ({
      key: validator.operatorAddress,
      label: validator.moniker?.trim() || validator.operatorAddress,
      operatorAddress: validator.operatorAddress,
      netUakt: Number(net)
    }))
    .sort((a, b) => Math.abs(b.netUakt) - Math.abs(a.netUakt));
  const others = flows.slice(count);
  const bars = [
    ...flows.slice(0, count),
    ...(others.length > 0
      ? [{ key: OTHERS_KEY, label: `${others.length} more`, operatorAddress: undefined, netUakt: others.reduce((sum, { netUakt }) => sum + netUakt, 0) }]
      : [])
  ];
  const widest = Math.max(1, ...bars.map(({ netUakt }) => Math.abs(netUakt)));

  return bars.map(bar => ({ ...bar, width: Math.abs(bar.netUakt) / widest }));
}

const CHANGE_LABELS: Record<StakeChange["type"], string> = {
  delegate: "Delegated",
  undelegate: "Undelegated",
  cancel_undelegation: "Undelegation cancelled",
  redelegate_in: "Redelegated from",
  redelegate_out: "Redelegated to"
};

export function stakeChangeLabel(type: StakeChange["type"]) {
  return CHANGE_LABELS[type];
}

export function signedStakeChange({ type, amount }: Pick<StakeChange, "type" | "amount">) {
  return type === "undelegate" || type === "redelegate_out" ? -Number(amount) : Number(amount);
}
