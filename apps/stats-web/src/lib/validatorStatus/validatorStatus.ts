import { formatLongDate } from "@/lib/statsFormat/statsFormat";
import type { ValidatorDetail } from "@/services/explorer-api/explorer-api.service";

export function validatorStatusText({ status, jailed, inactiveSince }: Pick<ValidatorDetail, "status" | "jailed" | "inactiveSince">) {
  if (status === "bonded") return "Active";

  const state = jailed ? "Jailed" : "Inactive";
  return inactiveSince ? `${state} since ${formatLongDate(new Date(inactiveSince).getTime())}` : state;
}
