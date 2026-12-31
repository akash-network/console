import escapeHtml from "lodash/escape";

import type { DnsChange, FailoverReason } from "@src/failover/model-schemas";
import type { UserOutput } from "@src/user/repositories";
import type { CreateNotificationInput } from "../notification/notification.service";

export type DeploymentFailoverNotice = "moved" | "no_provider" | "still_running_elsewhere" | "too_many_moves" | "stores_data" | "stopped" | "partly_stopped";

type DeploymentFailoverVars = {
  failoverId: string;
  notice: DeploymentFailoverNotice;
  deploymentName: string;
  reason: FailoverReason;
  dnsChanges: Pick<DnsChange, "domain" | "toHost" | "state">[];
  deploymentUrl: string;
};

const CAUSES: Record<FailoverReason, string> = {
  lease_lost: "its provider closed the lease",
  provider_offline: "its provider went offline",
  requested: "you asked us to move it"
};

/** The deployment's name and domains are its owner's text and the hosts come from a provider, so all of them are escaped. */
export function deploymentFailoverNotification(user: UserOutput, vars: DeploymentFailoverVars): CreateNotificationInput {
  const { summary, description, action } = contentOf(vars);

  return {
    notificationId: `deploymentFailover.${vars.failoverId}.${user.id}`,
    payload: { summary, description, actions: [{ label: action, url: vars.deploymentUrl }] },
    user: { id: user.id, email: user.email }
  };
}

function contentOf({ notice, deploymentName, reason, dnsChanges }: DeploymentFailoverVars): { summary: string; description: string; action: string } {
  const name = `<strong>${escapeHtml(deploymentName)}</strong>`;
  const cause = CAUSES[reason];

  switch (notice) {
    case "moved":
      return {
        summary: "Your Akash deployment moved to a new provider",
        description: [`${name} is running on a new provider because ${cause}.`, ...dnsChanges.map(describeDnsChange)].join(" "),
        action: "Open the deployment"
      };
    case "no_provider":
      return {
        summary: "Your Akash deployment was closed: no other provider could run it",
        description:
          `${name} stopped because ${cause}. We looked for another provider for 24 hours and none could run it at a similar price, ` +
          "so we closed the deployment and returned what was left of its funds to your account.",
        action: "Open the deployment"
      };
    case "still_running_elsewhere":
      return {
        summary: "Part of your Akash deployment stopped: no other provider could run it",
        description:
          `Part of ${name} stopped because ${cause}. We looked for another provider for 24 hours and none could run it at a similar price. ` +
          "The rest of the deployment is still running.",
        action: "Open the deployment"
      };
    case "too_many_moves":
      return {
        summary: "We stopped moving your Akash deployment",
        description:
          `${name} needs a new provider because ${cause}, but it already moved three times in the last 24 hours. ` +
          "Something in the app may be making providers drop it. Check its logs, then deploy it again.",
        action: "Open the deployment"
      };
    case "stopped":
      return {
        summary: "We stopped moving your Akash deployment",
        description:
          `${name} has no provider because ${cause}, and failover was turned off before we found it another one. ` +
          "It isn't running. Deploy it again if you still need it.",
        action: "Open the deployment"
      };
    case "partly_stopped":
      return {
        summary: "We stopped moving part of your Akash deployment",
        description:
          `Part of ${name} has no provider because ${cause}, and failover was turned off before we found it another one. ` +
          "That part isn't running, but the rest of the deployment is.",
        action: "Open the deployment"
      };
    case "stores_data":
      return {
        summary: "Your Akash deployment's provider is offline",
        description:
          `The provider running ${name} has been offline for an hour. We didn't move the deployment because its data is stored on that provider ` +
          "and wouldn't move with it. You can wait for the provider to come back, or move without the data.",
        action: "Choose what to do"
      };
  }
}

function describeDnsChange({ domain, toHost, state }: Pick<DnsChange, "domain" | "toHost" | "state">): string {
  const name = `<strong>${escapeHtml(domain)}</strong>`;
  if (state === "updated") return `We pointed ${name} at the new provider in Cloudflare.`;
  if (!toHost) return `Check where ${name} points: the deployment's page shows its new address.`;

  return `To keep ${name} working, point its CNAME record at <strong>${escapeHtml(toHost)}</strong>.`;
}
