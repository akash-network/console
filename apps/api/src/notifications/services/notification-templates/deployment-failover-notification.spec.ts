import { describe, expect, it } from "vitest";

import { type DeploymentFailoverNotice, deploymentFailoverNotification } from "./deployment-failover-notification";

import { createUser } from "@test/seeders/user.seeder";

type Vars = Parameters<typeof deploymentFailoverNotification>[1];

const URL = "https://console.akash.network/deployments/123";

describe(deploymentFailoverNotification.name, () => {
  it.each<{ notice: DeploymentFailoverNotice; summary: string; says: string; action: string }>([
    { notice: "moved", summary: "Your Akash deployment moved to a new provider", says: "is running on a new provider", action: "Open the deployment" },
    {
      notice: "no_provider",
      summary: "Your Akash deployment was closed: no other provider could run it",
      says: "returned what was left of its funds",
      action: "Open the deployment"
    },
    {
      notice: "still_running_elsewhere",
      summary: "Part of your Akash deployment stopped: no other provider could run it",
      says: "The rest of the deployment is still running.",
      action: "Open the deployment"
    },
    { notice: "too_many_moves", summary: "We stopped moving your Akash deployment", says: "already moved three times", action: "Open the deployment" },
    { notice: "stopped", summary: "We stopped moving your Akash deployment", says: "failover was turned off", action: "Open the deployment" },
    {
      notice: "partly_stopped",
      summary: "We stopped moving part of your Akash deployment",
      says: "That part isn't running, but the rest of the deployment is.",
      action: "Open the deployment"
    },
    { notice: "stores_data", summary: "Your Akash deployment's provider is offline", says: "move without the data", action: "Choose what to do" }
  ])("tells the owner about $notice", ({ notice, summary, says, action }) => {
    const { payload, notificationId, user } = notify({ notice });

    expect(notificationId).toBe("deploymentFailover.failover-1.user-1");
    expect(user).toEqual({ id: "user-1", email: "user@example.com" });
    expect(payload.summary).toBe(summary);
    expect(payload.description).toContain("<strong>my app</strong>");
    expect(payload.description).toContain(says);
    expect(payload.actions).toEqual([{ label: action, url: URL }]);
  });

  it.each([
    { reason: "lease_lost", says: "its provider closed the lease" },
    { reason: "provider_offline", says: "its provider went offline" },
    { reason: "requested", says: "you asked us to move it" }
  ] as const)("says why for $reason", ({ reason, says }) => {
    expect(notify({ reason }).payload.description).toContain(says);
  });

  it("says what happened to each domain and names the record to change", () => {
    const { payload } = notify({
      dnsChanges: [
        { domain: "a.example.com", toHost: "x.new.net", state: "updated" },
        { domain: "b.example.com", toHost: "y.new.net", state: "manual" },
        { domain: "c.example.com", toHost: null, state: "manual" }
      ]
    });

    expect(payload.description).toContain("We pointed <strong>a.example.com</strong> at the new provider in Cloudflare.");
    expect(payload.description).toContain("point its CNAME record at <strong>y.new.net</strong>");
    expect(payload.description).toContain("Check where <strong>c.example.com</strong> points");
  });

  it("escapes markup in the name, the domains and the hosts", () => {
    const { payload } = notify({ deploymentName: "<img src=x>", dnsChanges: [{ domain: "<b>", toHost: "<i>", state: "manual" }] });

    expect(payload.description).not.toMatch(/<img|<b>|<i>/);
    expect(payload.description).toContain("&lt;img src=x&gt;");
  });

  function notify(vars: Partial<Vars>) {
    return deploymentFailoverNotification(createUser({ id: "user-1", email: "user@example.com" }), {
      failoverId: "failover-1",
      notice: "moved",
      deploymentName: "my app",
      reason: "lease_lost",
      dnsChanges: [],
      deploymentUrl: URL,
      ...vars
    });
  }
});
