import { describe, expect, it } from "bun:test";

import { activityDestinationOf, SUMMARY_DESTINATION } from "./activityDestinations";

import { buildActivity } from "@tests/seeders/activity";

describe("activityDestinations", () => {
  describe(activityDestinationOf.name, () => {
    it("leads a close still running to its deployment", () => {
      const activity = buildActivity({ type: "deployment_close", status: "pending", meta: { dseq: "1234" } });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments/1234", label: "View deployment" });
    });

    it("leads a finished close to its deployment", () => {
      const activity = buildActivity({ type: "deployment_close", status: "succeeded", meta: { dseq: "1234" } });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments/1234", label: "View deployment" });
    });

    it("leads a failed close to the settings where the user can close the deployment again", () => {
      const activity = buildActivity({
        type: "deployment_close",
        status: "failed",
        meta: { dseq: "1234", error: { code: "close_incomplete", message: "The deployment is still open." } }
      });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments/1234?tab=SETTINGS", label: "Open settings" });
    });

    it("leads a close of one deployment in a bulk close to that deployment", () => {
      const activity = buildActivity({ type: "deployment_close", status: "succeeded", meta: { dseq: "1234", batchId: "batch-1" } });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments/1234", label: "View deployment" });
    });

    it("leads a close about no particular deployment to the deployments list", () => {
      const activity = buildActivity({ type: "deployment_close", status: "failed", meta: {} });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments", label: "View deployments" });
    });

    it.each(["pending", "succeeded"] as const)("leads a %s create to choosing a provider for its deployment", status => {
      const activity = buildActivity({ type: "deployment_create", status, meta: { dseq: "1234" } });

      expect(activityDestinationOf(activity)).toEqual({ href: "/new-deployment/configure/1234", label: "Choose a provider" });
    });

    it("leads a failed create back to configuring a new deployment, since it left none behind", () => {
      const activity = buildActivity({
        type: "deployment_create",
        status: "failed",
        meta: { dseq: "1234", error: { code: "create_incomplete", message: "The deployment was not created." } }
      });

      expect(activityDestinationOf(activity)).toEqual({ href: "/new-deployment/configure", label: "New deployment" });
    });

    it.each(["pending" as const, "succeeded" as const])("leads a %s update to its deployment", status => {
      const activity = buildActivity({ type: "deployment_update", status, meta: { dseq: "1234" } });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments/1234", label: "View deployment" });
    });

    it.each(["pending", "succeeded"] as const)("leads a %s deploy to its deployment", status => {
      const activity = buildActivity({ type: "lease_create", status, meta: { dseq: "1234" } });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments/1234", label: "View deployment" });
    });

    it("leads a deploy that failed back to choosing a provider for its deployment", () => {
      const activity = buildActivity({
        type: "lease_create",
        status: "failed",
        meta: { dseq: "1234", error: { code: "lease_not_created", message: "No lease." } }
      });

      expect(activityDestinationOf(activity)).toEqual({ href: "/new-deployment/configure/1234", label: "Choose a provider" });
    });

    it("leads a deploy that failed with no reason back to choosing a provider", () => {
      const activity = buildActivity({ type: "lease_create", status: "failed", meta: { dseq: "1234" } });

      expect(activityDestinationOf(activity)).toEqual({ href: "/new-deployment/configure/1234", label: "Choose a provider" });
    });

    it("leads a deploy whose provider never received it to its deployment, where it can be sent again", () => {
      const activity = buildActivity({
        type: "lease_create",
        status: "failed",
        meta: { dseq: "1234", error: { code: "manifest_not_delivered", message: "Not sent." } }
      });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments/1234", label: "View deployment" });
    });

    it("leads a deploy whose provider closed its lease before receiving it to its deployment, which no provider can bid on again", () => {
      const activity = buildActivity({
        type: "lease_create",
        status: "failed",
        meta: { dseq: "1234", error: { code: "lease_closed_before_manifest", message: "Closed before it was sent." } }
      });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments/1234", label: "View deployment" });
    });

    it.each(["no_provider_bids", "no_reachable_provider", "deployment_closed"])(
      "leads a one-click deploy closed before Console picked its provider (%s) to where its deployment can be deployed again",
      code => {
        const activity = buildActivity({ type: "lease_create", status: "failed", meta: { dseq: "1234", providers: [], error: { code, message: "Closed." } } });

        expect(activityDestinationOf(activity)).toEqual({ href: "/deployments/1234?tab=UPDATE", label: "Deploy again" });
      }
    );

    it("leads a create about no particular deployment to the deployments list", () => {
      const activity = buildActivity({ type: "deployment_create", status: "failed", meta: {} });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments", label: "View deployments" });
    });

    it("leads a failed update to the tab where the user can update the deployment again", () => {
      const activity = buildActivity({
        type: "deployment_update",
        status: "failed",
        meta: { dseq: "1234", error: { code: "update_failed", message: "Deployment closed" } }
      });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments/1234?tab=UPDATE", label: "Open update" });
    });

    it("leads an update about no particular deployment to the deployments list", () => {
      const activity = buildActivity({ type: "deployment_update", status: "failed", meta: {} });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments", label: "View deployments" });
    });

    it("leads a rename to its deployment", () => {
      const activity = buildActivity({ type: "deployment_rename", status: "succeeded", meta: { dseq: "1234" } });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments/1234", label: "View deployment" });
    });

    it("leads a GPU request update to its request", () => {
      const activity = buildActivity({ type: "gpu_request_update", status: "info", meta: { hardwareRequestId: "request-1" } });

      expect(activityDestinationOf(activity)).toEqual({ href: "/gpu-requests/request-1", label: "View request" });
    });

    it("leads a GPU request update about no particular request to the deployments list", () => {
      const activity = buildActivity({ type: "gpu_request_update", status: "info", meta: {} });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments", label: "View deployments" });
    });

    it("leads a template update to its template", () => {
      const activity = buildActivity({ type: "template_update", status: "info", meta: { templateId: "template-1" } });

      expect(activityDestinationOf(activity)).toEqual({ href: "/template/template-1", label: "View template" });
    });

    it.each([
      'Version 5 of "Postgres 16" is waiting for review',
      'Version 5 of "Postgres 16" is live',
      'Version 5 of "Postgres 16" was not approved',
      'Version 12 of "Postgres 16" failed the publish checks'
    ])("leads the version notice %s to the versions of its template", summary => {
      const activity = buildActivity({ type: "template_update", status: "info", meta: { templateId: "template-1", summary } });

      expect(activityDestinationOf(activity)).toEqual({ href: "/template/template-1?tab=versions", label: "View versions" });
    });

    it.each(['"Postgres 16" was hidden', '"Postgres 16" was removed', '"Version 2 of everything" is now an Official template', "Version of nothing"])(
      "leads the template notice %s to its template",
      summary => {
        const activity = buildActivity({ type: "template_update", status: "info", meta: { templateId: "template-1", summary } });

        expect(activityDestinationOf(activity)).toEqual({ href: "/template/template-1", label: "View template" });
      }
    );

    it("leads a version notice about no template to the user's templates", () => {
      const activity = buildActivity({ type: "template_update", status: "info", meta: { summary: 'Version 5 of "Postgres 16" is live' } });

      expect(activityDestinationOf(activity)).toEqual({ href: "/templates/mine", label: "View templates" });
    });

    it("leads a template update about the publisher rather than one template to the user's templates", () => {
      const activity = buildActivity({ type: "template_update", status: "info", meta: {} });

      expect(activityDestinationOf(activity)).toEqual({ href: "/templates/mine", label: "View templates" });
    });

    it("leads a rename about no particular deployment to the deployments list", () => {
      const activity = buildActivity({ type: "deployment_rename", status: "succeeded", meta: {} });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments", label: "View deployments" });
    });

    it("leads a deploy about no particular deployment to the deployments list", () => {
      const activity = buildActivity({ type: "lease_create", status: "failed", meta: {} });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments", label: "View deployments" });
    });

    it.each(["deployment_closed_alert", "deployment_reclaim_alert"] as const)("leads a %s to the deployment it is about", type => {
      const activity = buildActivity({
        type,
        status: "info",
        meta: { alertId: "4f1c2a8e-0b5d-4e6f-9a7b-1c2d3e4f5a6b", summary: "Deployment 1234 closed", dseq: "1234" }
      });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments/1234", label: "View deployment" });
    });

    it.each(["deployment_closed_alert", "deployment_reclaim_alert"] as const)(
      "leads a %s filed in an organization to the deployment in that organization",
      type => {
        const activity = buildActivity({
          type,
          status: "info",
          meta: {
            alertId: "4f1c2a8e-0b5d-4e6f-9a7b-1c2d3e4f5a6b",
            summary: "Deployment 1234 closed",
            dseq: "1234",
            organizationId: "9d3b8f0e-2c4a-4b1e-8f6d-7a5c3e1b9d2f"
          }
        });

        expect(activityDestinationOf(activity)).toEqual({ href: "/deployments/1234?org=9d3b8f0e-2c4a-4b1e-8f6d-7a5c3e1b9d2f", label: "View deployment" });
      }
    );

    it("leads an alert about no particular deployment to the deployments list", () => {
      const activity = buildActivity({
        type: "deployment_closed_alert",
        status: "info",
        meta: { alertId: "4f1c2a8e-0b5d-4e6f-9a7b-1c2d3e4f5a6b", summary: "A deployment closed" }
      });

      expect(activityDestinationOf(activity)).toEqual({ href: "/deployments", label: "View deployments" });
    });

    it("leads a wallet balance alert to billing in the organization it is filed in, where its wallet can be topped up", () => {
      const activity = buildActivity({
        type: "wallet_balance_alert",
        status: "info",
        meta: {
          alertId: "4f1c2a8e-0b5d-4e6f-9a7b-1c2d3e4f5a6b",
          summary: "Wallet balance is below 10 AKT",
          organizationId: "9d3b8f0e-2c4a-4b1e-8f6d-7a5c3e1b9d2f"
        }
      });

      expect(activityDestinationOf(activity)).toEqual({ href: "/billing?org=9d3b8f0e-2c4a-4b1e-8f6d-7a5c3e1b9d2f", label: "View billing" });
    });

    it("leads a wallet balance alert filed in no organization to billing in the active one", () => {
      const activity = buildActivity({
        type: "wallet_balance_alert",
        status: "info",
        meta: { alertId: "4f1c2a8e-0b5d-4e6f-9a7b-1c2d3e4f5a6b", summary: "Wallet balance is below 10 AKT" }
      });

      expect(activityDestinationOf(activity)).toEqual({ href: "/billing", label: "View billing" });
    });
  });

  describe("SUMMARY_DESTINATION", () => {
    it("leads a summary of several deployments to the deployments list", () => {
      expect(SUMMARY_DESTINATION).toEqual({ href: "/deployments", label: "View deployments" });
    });
  });
});
