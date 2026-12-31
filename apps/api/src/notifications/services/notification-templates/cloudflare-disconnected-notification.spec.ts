import { describe, expect, it } from "vitest";

import { cloudflareDisconnectedNotification } from "./cloudflare-disconnected-notification";

import { createUser } from "@test/seeders/user.seeder";

const SETTINGS_URL = "https://console.akash.network/organization?org=org-1";

describe(cloudflareDisconnectedNotification.name, () => {
  it("asks the owner to connect Cloudflare again", () => {
    const { notificationId, payload, user } = notify({ organizationName: null });

    expect(notificationId).toBe("cloudflareDisconnected.connection-1.user-1");
    expect(user).toEqual({ id: "user-1", email: "user@example.com" });
    expect(payload.summary).toBe("Akash Console can no longer update your domains");
    expect(payload.description).toContain("failover moves a deployment. This happens when the access is removed on Cloudflare.");
    expect(payload.actions).toEqual([{ label: "Connect Cloudflare", url: SETTINGS_URL }]);
  });

  it("names the team, escaped", () => {
    expect(notify({ organizationName: "<b>Acme</b>" }).payload.description).toContain("moves a deployment of <strong>&lt;b&gt;Acme&lt;/b&gt;</strong>. ");
  });

  function notify({ organizationName }: { organizationName: string | null }) {
    const user = createUser({ id: "user-1", email: "user@example.com" });

    return cloudflareDisconnectedNotification(user, { connectionId: "connection-1", organizationName, settingsUrl: SETTINGS_URL });
  }
});
