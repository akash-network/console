import { z } from "zod";

import { formatCoins } from "@/lib/coins/coins";
import type { ProposalDetail } from "@/services/explorer-api/explorer-api.service";

type ProposalMessage = ProposalDetail["messages"][number];

export interface RequestedChange {
  label: string;
  value: string;
}

const SpendSchema = z.object({ recipient: z.string(), amount: z.array(z.object({ denom: z.string(), amount: z.string() })) });
const UpgradeSchema = z.object({ plan: z.object({ name: z.string(), height: z.string() }) });
const ParameterChangesSchema = z.object({ changes: z.array(z.object({ subspace: z.string(), key: z.string(), value: z.string() })) });

/** Turns `/cosmos.distribution.v1beta1.MsgCommunityPoolSpend` into `Community pool spend`. */
export function messageTypeLabel(typeUrl: string) {
  const name = typeUrl
    .slice(typeUrl.lastIndexOf(".") + 1)
    .replace(/^Msg/, "")
    .replace(/Proposal$/, "");
  const words = name.replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase();

  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What a message asks for, for the kinds of messages most proposals carry; the others are only shown raw. */
export function toRequestedChanges({ content }: ProposalMessage): RequestedChange[] {
  const { data: spend } = SpendSchema.safeParse(content);
  if (spend) {
    return [
      { label: "Amount", value: formatCoins(spend.amount) },
      { label: "Recipient", value: spend.recipient }
    ];
  }

  const { data: upgrade } = UpgradeSchema.safeParse(content);
  if (upgrade) {
    return [
      { label: "Version", value: upgrade.plan.name },
      { label: "At block", value: Number(upgrade.plan.height).toLocaleString("en-US") }
    ];
  }

  const { data: parameters } = ParameterChangesSchema.safeParse(content);
  return parameters?.changes.map(({ subspace, key, value }) => ({ label: `${subspace} / ${key}`, value })) ?? [];
}
