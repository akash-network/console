import escapeHtml from "lodash/escape";

import type { UserOutput } from "@src/user/repositories";
import type { CreateNotificationInput } from "../notification/notification.service";

type CloudflareDisconnectedVars = { connectionId: string; organizationName: string | null; settingsUrl: string };

export function cloudflareDisconnectedNotification(user: UserOutput, vars: CloudflareDisconnectedVars): CreateNotificationInput {
  const whose = vars.organizationName ? ` of <strong>${escapeHtml(vars.organizationName)}</strong>` : "";

  return {
    notificationId: `cloudflareDisconnected.${vars.connectionId}.${user.id}`,
    payload: {
      summary: "Akash Console can no longer update your domains",
      description:
        `Cloudflare stopped accepting the access you gave Akash Console, so your domains won't follow if failover moves a deployment${whose}. ` +
        "This happens when the access is removed on Cloudflare. If you still want Console to update your domains, connect Cloudflare again.",
      actions: [{ label: "Connect Cloudflare", url: vars.settingsUrl }]
    },
    user: { id: user.id, email: user.email }
  };
}
