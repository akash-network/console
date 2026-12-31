import type { SanctionedRegionAccess } from "@src/user/model-schemas/account-status-event/account-status-event.schema";
import type { UserOutput } from "@src/user/repositories/user/user.repository";
import type { SanctionedRegionAccessOutcome } from "./sanctioned-region-alert.job";

const HEADLINE_BY_OUTCOME: Record<SanctionedRegionAccessOutcome, string> = {
  suspended: ":rotating_light: *Account suspended: access from a sanctioned region*",
  reported: ":warning: *Access from a sanctioned region (report mode, no action taken)*"
};

const CHECKPOINT_LABELS: Record<SanctionedRegionAccess["checkpoint"], string> = {
  sign_in: "sign-in",
  checkout: "checkout"
};

function escapeSlackText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function describeAccount(account: Pick<UserOutput, "id" | "email"> | undefined, userId: string, adminUrl: string | undefined): string {
  const name = escapeSlackText(account?.email || userId);

  if (!adminUrl) return name;

  return `${name} · <${adminUrl}/users/${encodeURIComponent(userId)}|Admin>`;
}

function describeLocation(access: SanctionedRegionAccess): string {
  const location = access.regionCode ? `${access.countryCode}-${access.regionCode}` : access.countryCode;

  return `${escapeSlackText(location)} (matched ${escapeSlackText(access.matchedCode)})`;
}

export function buildSanctionedRegionAlertMessage(input: {
  account: Pick<UserOutput, "id" | "email"> | undefined;
  userId: string;
  access: SanctionedRegionAccess;
  outcome: SanctionedRegionAccessOutcome;
  detectedAt: string;
  adminUrl?: string;
}): { text: string } {
  const lines = [
    HEADLINE_BY_OUTCOME[input.outcome],
    describeAccount(input.account, input.userId, input.adminUrl),
    `User ID: ${input.userId}`,
    `IP: ${escapeSlackText(input.access.ip ?? "unknown")} · Location: ${describeLocation(input.access)}`,
    `At: ${CHECKPOINT_LABELS[input.access.checkpoint]} · ${input.detectedAt}`
  ];

  if (input.outcome === "suspended") {
    lines.push("Leases are being closed and the user gets the generic review email. Hold refunds until the account is reinstated.");
  }

  return { text: lines.join("\n") };
}
