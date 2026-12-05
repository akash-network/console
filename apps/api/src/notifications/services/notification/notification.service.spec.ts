import { type DeepMockProxy, mock, mockDeep, type MockProxy } from "@akashnetwork/dev-config/test/mock";
import { ApiError } from "@akashnetwork/openapi-sdk";
import { afterEach, describe, expect, it, vi } from "bun:test";

import type { VerifiedEmailService } from "@src/auth/services/verified-email/verified-email.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import type { OrganizationOutput, OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import type { UserOutput, UserRepository } from "@src/user/repositories";
import type { NotificationsApiClient, NotificationsInternalApiClient } from "../../providers/notifications-api.provider";
import { type CreateNotificationInput, NotificationService } from "./notification.service";

describe(NotificationService.name, () => {
  describe("createDefaultChannel", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("calls API to create default email channel with user's email", async () => {
      vi.useFakeTimers();
      const { service, api } = setup();

      const user = { id: "user-1", email: "user@example.com" };
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);

      await Promise.all([service.createDefaultChannel(user), vi.runAllTimersAsync()]);

      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledWith(
        {
          data: {
            name: "Default",
            type: "email",
            config: {
              addresses: [user.email!]
            }
          }
        },
        { headers: { "x-user-id": user.id, "x-user-email": "user@example.com", "x-user-email-verified": "false" } }
      );
    });

    it("passes the user's timezone on for the dates in the channel's emails", async () => {
      const { service, api } = setup();
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);

      await service.createDefaultChannel({ id: "user-1", email: "user@example.com", timezone: "Europe/Paris" });

      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledWith(
        { data: { name: "Default", type: "email", config: { addresses: ["user@example.com"] }, timezone: "Europe/Paris" } },
        { headers: { "x-user-id": "user-1", "x-user-email": "user@example.com", "x-user-email-verified": "false" } }
      );
    });

    it("leaves the timezone out while the user's is unknown", async () => {
      const { service, api } = setup();
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);

      await service.createDefaultChannel({ id: "user-1", email: "user@example.com", timezone: null });

      expect(api.v1.createDefaultNotificationChannel.mock.calls[0][0]).toStrictEqual({
        data: { name: "Default", type: "email", config: { addresses: ["user@example.com"] } }
      });
    });

    it("retries if notification service returns an error", async () => {
      vi.useFakeTimers();
      const { service, api } = setup();

      const user = { id: "user-1", email: "user@example.com" };
      api.v1.createDefaultNotificationChannel.mockRejectedValueOnce(new ApiError(500, { message: "boom" }, "POST /v1/notification-channels/default → 500"));
      api.v1.createDefaultNotificationChannel.mockResolvedValueOnce({} as never);

      await Promise.all([service.createDefaultChannel(user), vi.runAllTimersAsync()]);

      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledTimes(2);
    });

    it("attributes the default channel to the user's personal organization", async () => {
      const { service, api, organizationRepository } = setup();
      organizationRepository.findPersonalByUserId.mockResolvedValue(mock<OrganizationOutput>({ id: "personal-organization-1", type: "personal" }));
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);

      await service.createDefaultChannel({ id: "user-1", email: "user@example.com" });

      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledWith(expect.anything(), {
        headers: {
          "x-user-id": "user-1",
          "x-organization-id": "personal-organization-1",
          "x-organization-type": "personal",
          "x-user-email": "user@example.com",
          "x-user-email-verified": "false"
        }
      });
    });
  });

  describe("account email", () => {
    it("names the email Auth0 reports verified, looking up the Auth0 id of a user given without one", async () => {
      const { service, api, userRepository, verifiedEmailService } = setup();
      userRepository.findById.calledWith("user-1").mockResolvedValue({ id: "user-1", userId: "auth0|user-1" } as UserOutput);
      verifiedEmailService.getRecentVerifiedEmail.calledWith("auth0|user-1").mockResolvedValue("user@example.com");
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);

      await service.createDefaultChannel({ id: "user-1", email: "user@example.com" });

      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledWith(expect.anything(), {
        headers: { "x-user-id": "user-1", "x-user-email": "user@example.com", "x-user-email-verified": "true" }
      });
      expect(verifiedEmailService.getVerifiedEmail).not.toHaveBeenCalled();
    });

    it("asks Auth0 nothing and names the account email as unverified for a user without an Auth0 id", async () => {
      const { service, api, userRepository, verifiedEmailService, logger } = setup();
      userRepository.findById.mockResolvedValue(undefined);
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);

      await service.createDefaultChannel({ id: "user-1", email: "user@example.com" });

      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledWith(expect.anything(), {
        headers: { "x-user-id": "user-1", "x-user-email": "user@example.com", "x-user-email-verified": "false" }
      });
      expect(verifiedEmailService.getRecentVerifiedEmail).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("reads Auth0 afresh when confirming the account email", async () => {
      const { service, api, verifiedEmailService } = setup();
      verifiedEmailService.getVerifiedEmail.calledWith("auth0|user-1").mockResolvedValue("user@example.com");
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);

      await service.confirmAccountEmail({ id: "user-1", userId: "auth0|user-1", email: "user@example.com" });

      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledWith(
        { data: { name: "Default", type: "email", config: { addresses: ["user@example.com"] } } },
        { headers: { "x-user-id": "user-1", "x-user-email": "user@example.com", "x-user-email-verified": "true" } }
      );
      expect(verifiedEmailService.getRecentVerifiedEmail).not.toHaveBeenCalled();
    });

    it("names the account email as unverified when Auth0 cannot be read", async () => {
      const { service, api, verifiedEmailService, logger } = setup();
      const error = new Error("Auth0 unavailable");
      verifiedEmailService.getRecentVerifiedEmail.mockRejectedValue(error);
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);

      await service.createDefaultChannel({ id: "user-1", userId: "auth0|user-1", email: "user@example.com" });

      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledWith(expect.anything(), {
        headers: { "x-user-id": "user-1", "x-user-email": "user@example.com", "x-user-email-verified": "false" }
      });
      expect(logger.warn).toHaveBeenCalledWith({ event: "ACCOUNT_EMAIL_VERIFICATION_LOOKUP_FAILED", userId: "user-1", error });
    });
  });

  describe("createNotification", () => {
    it("attributes the notification to the user's personal organization when they have one", async () => {
      const { service, apiInternal, organizationRepository } = setup();
      const personalOrganization = mock<OrganizationOutput>({ id: "personal-organization-1", type: "personal" });
      organizationRepository.findPersonalByUserId.mockResolvedValue(personalOrganization);
      apiInternal.v1.createNotification.mockResolvedValue({} as never);

      await service.createNotification({
        notificationId: "n-1",
        payload: { summary: "s", description: "d" },
        user: { id: "user-1", email: "user@example.com" }
      });

      expect(organizationRepository.findPersonalByUserId).toHaveBeenCalledWith("user-1");
      expect(apiInternal.v1.createNotification).toHaveBeenCalledWith(expect.anything(), {
        headers: { "x-user-id": "user-1", "x-organization-id": "personal-organization-1", "x-organization-type": "personal" }
      });
    });

    it("sends the notification to the user's own email alone through the internal client", async () => {
      vi.useFakeTimers();
      const { service, apiInternal } = setup();

      const input: CreateNotificationInput = {
        user: { id: "user-1", email: "user@example.com" },
        notificationId: "notif-1",
        payload: { summary: "s", description: "d" }
      };

      apiInternal.v1.createNotification.mockResolvedValueOnce(undefined as never);

      await Promise.all([service.createNotification(input), vi.runAllTimersAsync()]);

      expect(apiInternal.v1.createNotification).toHaveBeenCalledTimes(1);
      expect(apiInternal.v1.createNotification).toHaveBeenCalledWith(
        {
          notificationId: input.notificationId,
          payload: input.payload,
          recipient: "user@example.com"
        },
        { headers: { "x-user-id": input.user.id } }
      );
    });

    it("sends nothing to a user without an email address", async () => {
      const { service, api, apiInternal } = setup();

      await expect(
        service.createNotification({ notificationId: "n-1", payload: { summary: "s", description: "d" }, user: { id: "user-1", email: null } })
      ).rejects.toThrow("Failed to create notification: the user has no email address");

      expect(apiInternal.v1.createNotification).not.toHaveBeenCalled();
      expect(api.v1.createDefaultNotificationChannel).not.toHaveBeenCalled();
    });

    it("creates default channel and retries when channel not found and user has email", async () => {
      vi.useFakeTimers();
      const { service, api, apiInternal } = setup();

      const input: CreateNotificationInput = {
        user: { id: "user-1", email: "user@example.com" },
        notificationId: "notif-1",
        payload: { summary: "s", description: "d" }
      };

      const channelMissing = new ApiError(400, { code: "NOTIFICATION_CHANNEL_NOT_FOUND" }, "POST /internal/v1/jobs/notification → 400");
      apiInternal.v1.createNotification.mockRejectedValueOnce(channelMissing).mockResolvedValueOnce(undefined as never);
      api.v1.createDefaultNotificationChannel.mockResolvedValueOnce({} as never);

      await Promise.all([service.createNotification(input), vi.runAllTimersAsync()]);

      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledTimes(1);
      expect(apiInternal.v1.createNotification).toHaveBeenCalledTimes(2);

      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ config: { addresses: [input.user.email!] } }) }),
        { headers: { "x-user-id": input.user.id, "x-user-email": "user@example.com", "x-user-email-verified": "false" } }
      );
    });

    it("creates the default channel only once across retries when NOTIFICATION_CHANNEL_NOT_FOUND keeps coming back", async () => {
      vi.useFakeTimers();
      const { service, api, apiInternal } = setup();

      const input: CreateNotificationInput = {
        user: { id: "user-1", email: "user@example.com" },
        notificationId: "notif-1",
        payload: { summary: "s", description: "d" }
      };

      const channelMissing = new ApiError(400, { code: "NOTIFICATION_CHANNEL_NOT_FOUND" }, "POST /internal/v1/jobs/notification → 400");
      apiInternal.v1.createNotification.mockRejectedValue(channelMissing);
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);

      const [result] = await Promise.allSettled([service.createNotification(input), vi.runAllTimersAsync()]);

      expect(result.status).toBe("rejected");
      expect(apiInternal.v1.createNotification).toHaveBeenCalledTimes(5);
      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledTimes(1);
    });

    it("fails after retries without opening a channel if notification service is not available", async () => {
      vi.useFakeTimers();
      const { service, api, apiInternal } = setup();

      const input: CreateNotificationInput = {
        user: { id: "user-1", email: "user@example.com" },
        notificationId: "notif-1",
        payload: { summary: "s", description: "d" }
      };

      const error = new Error("fetch failed");
      apiInternal.v1.createNotification.mockRejectedValue(error);

      const [result] = await Promise.allSettled([service.createNotification(input), vi.runAllTimersAsync()]);

      expect(result.status).toBe("rejected");
      expect((result as PromiseRejectedResult).reason.cause).toBe(error);
      expect(apiInternal.v1.createNotification).toHaveBeenCalledTimes(5);
      expect(api.v1.createDefaultNotificationChannel).not.toHaveBeenCalled();
    });
  });

  describe("createNotificationOnce", () => {
    const input: CreateNotificationInput = {
      notificationId: "n-1",
      user: { id: "user-1", email: "user@example.com" },
      payload: { summary: "s", description: "d" }
    };
    const channelMissing = new ApiError(400, { code: "NOTIFICATION_CHANNEL_NOT_FOUND" }, "POST /internal/v1/jobs/notification → 400");

    it("sends the notification once on behalf of the user, to their own email alone", async () => {
      const { service, apiInternal } = setup();
      apiInternal.v1.createNotification.mockResolvedValue(undefined as never);

      await service.createNotificationOnce(input);

      expect(apiInternal.v1.createNotification).toHaveBeenCalledTimes(1);
      expect(apiInternal.v1.createNotification).toHaveBeenCalledWith(
        { notificationId: "n-1", payload: { summary: "s", description: "d" }, recipient: "user@example.com" },
        { headers: { "x-user-id": "user-1" } }
      );
    });

    it("fails without retrying when the notification cannot be sent", async () => {
      const { service, apiInternal, api } = setup();
      const error = new Error("unavailable");
      apiInternal.v1.createNotification.mockRejectedValue(error);

      await expect(service.createNotificationOnce(input)).rejects.toMatchObject({ message: "Failed to create notification", cause: error });
      expect(apiInternal.v1.createNotification).toHaveBeenCalledTimes(1);
      expect(api.v1.createDefaultNotificationChannel).not.toHaveBeenCalled();
    });

    it("opens the user's default channel and sends again once when the channel is missing", async () => {
      const { service, api, apiInternal } = setup();
      apiInternal.v1.createNotification.mockRejectedValueOnce(channelMissing).mockResolvedValueOnce(undefined as never);
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);

      await service.createNotificationOnce(input);

      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledWith(
        { data: { name: "Default", type: "email", config: { addresses: ["user@example.com"] } } },
        { headers: { "x-user-id": "user-1", "x-user-email": "user@example.com", "x-user-email-verified": "false" } }
      );
      expect(apiInternal.v1.createNotification).toHaveBeenCalledTimes(2);
    });

    it("opens the missing default channel in the user's timezone", async () => {
      const { service, api, apiInternal } = setup();
      apiInternal.v1.createNotification.mockRejectedValueOnce(channelMissing).mockResolvedValueOnce(undefined as never);
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);

      await service.createNotificationOnce({ ...input, user: { ...input.user, timezone: "Asia/Tokyo" } });

      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledWith(
        { data: { name: "Default", type: "email", config: { addresses: ["user@example.com"] }, timezone: "Asia/Tokyo" } },
        { headers: { "x-user-id": "user-1", "x-user-email": "user@example.com", "x-user-email-verified": "false" } }
      );
      expect(apiInternal.v1.createNotification).toHaveBeenCalledWith(
        { notificationId: "n-1", payload: { summary: "s", description: "d" }, recipient: "user@example.com" },
        { headers: { "x-user-id": "user-1" } }
      );
    });

    it("attributes the notification and the channel it opens to the user's personal organization", async () => {
      const { service, api, apiInternal, organizationRepository } = setup();
      organizationRepository.findPersonalByUserId.mockResolvedValue(mock<OrganizationOutput>({ id: "personal-organization-1", type: "personal" }));
      apiInternal.v1.createNotification.mockRejectedValueOnce(channelMissing).mockResolvedValueOnce(undefined as never);
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);

      await service.createNotificationOnce(input);

      const headers = { "x-user-id": "user-1", "x-organization-id": "personal-organization-1", "x-organization-type": "personal" };
      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledWith(expect.anything(), {
        headers: { ...headers, "x-user-email": "user@example.com", "x-user-email-verified": "false" }
      });
      expect(apiInternal.v1.createNotification).toHaveBeenNthCalledWith(2, expect.anything(), { headers });
    });

    it("fails when the notification still cannot be sent after opening the channel", async () => {
      const { service, api, apiInternal } = setup();
      apiInternal.v1.createNotification.mockRejectedValue(channelMissing);
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);

      await expect(service.createNotificationOnce(input)).rejects.toMatchObject({ cause: channelMissing });
      expect(apiInternal.v1.createNotification).toHaveBeenCalledTimes(2);
      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledTimes(1);
    });

    it("sends nothing and opens no channel for a user without an email address", async () => {
      const { service, api, apiInternal } = setup();

      await expect(service.createNotificationOnce({ ...input, user: { id: "user-1", email: null } })).rejects.toThrow(
        "Failed to create notification: the user has no email address"
      );
      expect(apiInternal.v1.createNotification).not.toHaveBeenCalled();
      expect(api.v1.createDefaultNotificationChannel).not.toHaveBeenCalled();
    });
  });

  describe("confirmAddress", () => {
    it("confirms the address of the link's token", async () => {
      const { service, apiInternal } = setup();
      apiInternal.v1.confirmAddress.mockResolvedValue(undefined as never);

      expect(await service.confirmAddress("link-token")).toBe(true);
      expect(apiInternal.v1.confirmAddress).toHaveBeenCalledWith({ token: "link-token" });
    });

    it("answers false for a link that confirms nothing", async () => {
      const { service, apiInternal } = setup();
      apiInternal.v1.confirmAddress.mockRejectedValue(
        new ApiError(400, { code: "INVALID_CONFIRMATION_LINK" }, "POST /internal/v1/address-confirmations → 400")
      );

      expect(await service.confirmAddress("used-token")).toBe(false);
    });

    it("fails when the notifications service fails", async () => {
      const { service, apiInternal } = setup();
      const error = new ApiError(500, { message: "boom" }, "POST /internal/v1/address-confirmations → 500");
      apiInternal.v1.confirmAddress.mockRejectedValue(error);

      await expect(service.confirmAddress("link-token")).rejects.toBe(error);
    });
  });

  describe("purgeUserData", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("asks the notifications service to purge the user's channels and alerts", async () => {
      const { service, apiInternal } = setup();
      apiInternal.v1.purge.mockResolvedValueOnce(undefined as never);

      await service.purgeUserData("user-1", "personal-organization-1");

      expect(apiInternal.v1.purge).toHaveBeenCalledWith({ userId: "user-1" }, { headers: { "x-organization-id": "personal-organization-1" } });
    });

    it("names no organization for a user who had no personal organization", async () => {
      const { service, apiInternal } = setup();
      apiInternal.v1.purge.mockResolvedValueOnce(undefined as never);

      await service.purgeUserData("user-1", null);

      expect(apiInternal.v1.purge).toHaveBeenCalledWith({ userId: "user-1" }, { headers: {} });
    });

    it("retries when the notifications service fails", async () => {
      vi.useFakeTimers();
      const { service, apiInternal } = setup();
      apiInternal.v1.purge.mockRejectedValueOnce(new ApiError(503, { message: "unavailable" }, "POST /internal/v1/users/user-1/purge → 503"));
      apiInternal.v1.purge.mockResolvedValueOnce(undefined as never);

      await Promise.all([service.purgeUserData("user-1", null), vi.runAllTimersAsync()]);

      expect(apiInternal.v1.purge).toHaveBeenCalledTimes(2);
    });
  });

  describe("moveDeploymentAlertsToProject", () => {
    it("asks the notifications service to file the organization's alerts of the owner's deployment into the project", async () => {
      const { service, apiInternal } = setup();
      apiInternal.v1.moveDeploymentAlertsToProject.mockResolvedValueOnce(undefined as never);

      await service.moveDeploymentAlertsToProject({
        organizationId: "organization-1",
        deployment: { owner: "akash1owner", dseq: "123" },
        projectId: "project-1"
      });

      expect(apiInternal.v1.moveDeploymentAlertsToProject).toHaveBeenCalledWith({
        organizationId: "organization-1",
        dseq: "123",
        data: { owner: "akash1owner", projectId: "project-1" }
      });
    });

    it("fails without retrying when the notifications service fails, leaving retries to its caller", async () => {
      const { service, apiInternal } = setup();
      const error = new ApiError(503, { message: "unavailable" }, "PUT /internal/v1/organizations/organization-1/deployment-alerts/123/project → 503");
      apiInternal.v1.moveDeploymentAlertsToProject.mockRejectedValueOnce(error);

      await expect(
        service.moveDeploymentAlertsToProject({ organizationId: "organization-1", deployment: { owner: "akash1owner", dseq: "123" }, projectId: "project-1" })
      ).rejects.toBe(error);

      expect(apiInternal.v1.moveDeploymentAlertsToProject).toHaveBeenCalledTimes(1);
    });
  });

  describe("releaseDepartedMemberAddress", () => {
    it("asks the notifications service to take the address off the organization's channels", async () => {
      const { service, apiInternal } = setup();
      apiInternal.v1.releaseDepartedMember.mockResolvedValueOnce(undefined as never);

      await service.releaseDepartedMemberAddress({ organizationId: "organization-1", addressSha256: "digest", fallbackAddresses: ["owner@example.com"] });

      expect(apiInternal.v1.releaseDepartedMember).toHaveBeenCalledWith({
        organizationId: "organization-1",
        data: { addressSha256: "digest", fallbackAddresses: ["owner@example.com"] }
      });
    });
  });

  describe("purgeOrganizationData", () => {
    it("asks the notifications service to delete the organization's alerts and channels", async () => {
      const { service, apiInternal } = setup();
      apiInternal.v1.purgeOrganization.mockResolvedValueOnce(undefined as never);

      await service.purgeOrganizationData("organization-1");

      expect(apiInternal.v1.purgeOrganization).toHaveBeenCalledWith({ organizationId: "organization-1" });
    });
  });

  describe("autoEnableDeploymentAlert", () => {
    it("files the alert into the organization and project of the deployment", async () => {
      const { service, api, userRepository, deploymentSettingRepository } = setup();
      userRepository.findById.mockResolvedValue({ id: "user-1", email: "user@example.com" } as UserOutput);
      api.v1.listNotificationChannels.mockResolvedValue({ data: [{ id: "channel-1" }] } as never);
      deploymentSettingRepository.findTenancy.mockResolvedValue({ organizationId: "organization-1", organizationType: "team", projectId: "project-1" });

      await service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" });

      expect(deploymentSettingRepository.findTenancy).toHaveBeenCalledWith({ walletAddress: "akash1abc", dseq: "123" });
      expect(api.v1.upsertDeploymentAlert).toHaveBeenCalledWith(expect.anything(), {
        headers: {
          "x-user-id": "user-1",
          "x-organization-id": "organization-1",
          "x-organization-type": "team",
          "x-project-id": "project-1",
          "x-owner-address": "akash1abc"
        }
      });
    });

    it("picks a channel among those of the deployment's organization, preferring the default one", async () => {
      const { service, api, userRepository, organizationRepository, deploymentSettingRepository } = setup();
      userRepository.findById.mockResolvedValue({ id: "user-1", email: "user@example.com" } as UserOutput);
      deploymentSettingRepository.findTenancy.mockResolvedValue(undefined);
      organizationRepository.findPersonalByUserId.mockResolvedValue(mock<OrganizationOutput>({ id: "personal-organization-1", type: "personal" }));
      api.v1.listNotificationChannels.mockResolvedValue({ data: [{ id: "other-channel" }, { id: "default-channel", isDefault: true }] } as never);

      await service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" });

      expect(api.v1.listNotificationChannels).toHaveBeenCalledWith(
        { page: 1, limit: 100 },
        { headers: { "x-user-id": "user-1", "x-organization-id": "personal-organization-1", "x-organization-type": "personal" } }
      );
      expect(api.v1.upsertDeploymentAlert).toHaveBeenCalledWith(
        { dseq: "123", data: { alerts: { deploymentClosed: { notificationChannelId: "default-channel", enabled: true } } } },
        expect.anything()
      );
    });

    it("opens the deployer's missing default channel in their timezone", async () => {
      const { service, api, userRepository, organizationRepository, deploymentSettingRepository } = setup();
      userRepository.findById.mockResolvedValue({ id: "user-1", email: "user@example.com", timezone: "Asia/Tokyo" } as UserOutput);
      deploymentSettingRepository.findTenancy.mockResolvedValue(undefined);
      organizationRepository.findPersonalByUserId.mockResolvedValue(mock<OrganizationOutput>({ id: "personal-organization-1", type: "personal" }));
      api.v1.listNotificationChannels
        .mockResolvedValueOnce({ data: [] } as never)
        .mockResolvedValueOnce({ data: [{ id: "default-channel", isDefault: true }] } as never);
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);

      await service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" });

      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledWith(
        { data: { name: "Default", type: "email", config: { addresses: ["user@example.com"] }, timezone: "Asia/Tokyo" } },
        expect.anything()
      );
      expect(api.v1.upsertDeploymentAlert).toHaveBeenCalledWith(
        { dseq: "123", data: { alerts: { deploymentClosed: { notificationChannelId: "default-channel", enabled: true } } } },
        expect.anything()
      );
    });

    it("creates a channel for the deployer in a team deployment's organization when they have none there", async () => {
      const { service, api, userRepository, deploymentSettingRepository } = setup();
      const teamHeaders = { "x-user-id": "user-1", "x-organization-id": "organization-1", "x-organization-type": "team", "x-project-id": "project-1" };
      userRepository.findById.mockResolvedValue({ id: "user-1", email: "user@example.com" } as UserOutput);
      deploymentSettingRepository.findTenancy.mockResolvedValue({ organizationId: "organization-1", organizationType: "team", projectId: "project-1" });
      api.v1.listNotificationChannels.mockResolvedValueOnce({ data: [] } as never).mockResolvedValueOnce({ data: [{ id: "team-channel" }] } as never);
      api.v1.createNotificationChannel.mockResolvedValue({ data: { id: "team-channel" } } as never);

      await service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" });

      expect(api.v1.listNotificationChannels).toHaveBeenCalledWith(expect.anything(), { headers: teamHeaders });
      expect(api.v1.createNotificationChannel).toHaveBeenCalledWith(
        { data: { name: "Deployment alerts", type: "email", config: { addresses: ["user@example.com"] }, isDefault: false } },
        { headers: { ...teamHeaders, "x-user-email": "user@example.com", "x-user-email-verified": "false" } }
      );
      expect(api.v1.createDefaultNotificationChannel).not.toHaveBeenCalled();
      expect(api.v1.upsertDeploymentAlert).toHaveBeenCalledWith(
        { dseq: "123", data: { alerts: { deploymentClosed: { notificationChannelId: "team-channel", enabled: true } } } },
        { headers: { ...teamHeaders, "x-owner-address": "akash1abc" } }
      );
    });

    it("names the deployer's verified email when opening a channel for them", async () => {
      const { service, api, userRepository, deploymentSettingRepository, verifiedEmailService } = setup();
      userRepository.findById.mockResolvedValue({ id: "user-1", userId: "auth0|user-1", email: "user@example.com" } as UserOutput);
      verifiedEmailService.getRecentVerifiedEmail.calledWith("auth0|user-1").mockResolvedValue("user@example.com");
      deploymentSettingRepository.findTenancy.mockResolvedValue({ organizationId: "organization-1", organizationType: "team", projectId: null });
      api.v1.listNotificationChannels.mockResolvedValue({ data: [] } as never);
      api.v1.createNotificationChannel.mockResolvedValue({ data: { id: "team-channel" } } as never);

      await service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" });

      expect(api.v1.createNotificationChannel).toHaveBeenCalledWith(expect.anything(), {
        headers: expect.objectContaining({ "x-user-email": "user@example.com", "x-user-email-verified": "true" })
      });
    });

    it("names the deployer's verified email when opening their missing default channel", async () => {
      const { service, api, userRepository, deploymentSettingRepository, verifiedEmailService } = setup();
      userRepository.findById.mockResolvedValue({ id: "user-1", userId: "auth0|user-1", email: "user@example.com" } as UserOutput);
      verifiedEmailService.getRecentVerifiedEmail.calledWith("auth0|user-1").mockResolvedValue("user@example.com");
      deploymentSettingRepository.findTenancy.mockResolvedValue(undefined);
      api.v1.listNotificationChannels.mockResolvedValueOnce({ data: [] } as never).mockResolvedValueOnce({ data: [{ id: "default-channel" }] } as never);
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);

      await service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" });

      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalledWith(expect.anything(), {
        headers: expect.objectContaining({ "x-user-email": "user@example.com", "x-user-email-verified": "true" })
      });
    });

    it("converges on the oldest team channel when a concurrent lease created one too", async () => {
      const { service, api, userRepository, deploymentSettingRepository } = setup();
      userRepository.findById.mockResolvedValue({ id: "user-1", email: "user@example.com" } as UserOutput);
      deploymentSettingRepository.findTenancy.mockResolvedValue({ organizationId: "organization-1", organizationType: "team", projectId: null });
      api.v1.listNotificationChannels
        .mockResolvedValueOnce({ data: [] } as never)
        .mockResolvedValueOnce({ data: [{ id: "concurrent-channel" }, { id: "created-channel" }] } as never);
      api.v1.createNotificationChannel.mockResolvedValue({ data: { id: "created-channel" } } as never);

      await service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" });

      expect(api.v1.upsertDeploymentAlert).toHaveBeenCalledWith(
        { dseq: "123", data: { alerts: { deploymentClosed: { notificationChannelId: "concurrent-channel", enabled: true } } } },
        expect.anything()
      );
    });

    it("falls back to the created team channel when the re-list does not show it yet", async () => {
      const { service, api, userRepository, deploymentSettingRepository } = setup();
      userRepository.findById.mockResolvedValue({ id: "user-1", email: "user@example.com" } as UserOutput);
      deploymentSettingRepository.findTenancy.mockResolvedValue({ organizationId: "organization-1", organizationType: "team", projectId: null });
      api.v1.listNotificationChannels.mockResolvedValue({ data: [] } as never);
      api.v1.createNotificationChannel.mockResolvedValue({ data: { id: "created-channel" } } as never);

      await service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" });

      expect(api.v1.upsertDeploymentAlert).toHaveBeenCalledWith(
        { dseq: "123", data: { alerts: { deploymentClosed: { notificationChannelId: "created-channel", enabled: true } } } },
        expect.anything()
      );
    });

    it("retries creating the team channel when the notifications service fails", async () => {
      vi.useFakeTimers();
      const { service, api, userRepository, deploymentSettingRepository } = setup();
      userRepository.findById.mockResolvedValue({ id: "user-1", email: "user@example.com" } as UserOutput);
      deploymentSettingRepository.findTenancy.mockResolvedValue({ organizationId: "organization-1", organizationType: "team", projectId: null });
      api.v1.listNotificationChannels.mockResolvedValue({ data: [] } as never);
      api.v1.createNotificationChannel
        .mockRejectedValueOnce(new ApiError(503, { message: "unavailable" }, "POST /v1/notification-channels → 503"))
        .mockResolvedValueOnce({ data: { id: "created-channel" } } as never);

      await Promise.all([service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" }), vi.runAllTimersAsync()]);

      expect(api.v1.createNotificationChannel).toHaveBeenCalledTimes(2);
      vi.useRealTimers();
    });

    it("uses the deployer's channel of a team deployment's organization when they have one", async () => {
      const { service, api, userRepository, deploymentSettingRepository } = setup();
      userRepository.findById.mockResolvedValue({ id: "user-1", email: "user@example.com" } as UserOutput);
      deploymentSettingRepository.findTenancy.mockResolvedValue({ organizationId: "organization-1", organizationType: "team", projectId: null });
      api.v1.listNotificationChannels.mockResolvedValue({ data: [{ id: "team-channel" }] } as never);

      await service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" });

      expect(api.v1.createNotificationChannel).not.toHaveBeenCalled();
      expect(api.v1.upsertDeploymentAlert).toHaveBeenCalledWith(
        { dseq: "123", data: { alerts: { deploymentClosed: { notificationChannelId: "team-channel", enabled: true } } } },
        expect.anything()
      );
    });

    it("files the alert into the organization of a deployment that has no project", async () => {
      const { service, api, userRepository, deploymentSettingRepository } = setup();
      userRepository.findById.mockResolvedValue({ id: "user-1", email: "user@example.com" } as UserOutput);
      api.v1.listNotificationChannels.mockResolvedValue({ data: [{ id: "channel-1" }] } as never);
      deploymentSettingRepository.findTenancy.mockResolvedValue({ organizationId: "organization-1", organizationType: "team", projectId: null });

      await service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" });

      expect(api.v1.upsertDeploymentAlert).toHaveBeenCalledWith(expect.anything(), {
        headers: { "x-user-id": "user-1", "x-organization-id": "organization-1", "x-organization-type": "team", "x-owner-address": "akash1abc" }
      });
    });

    it("files the alert into the user's personal organization when the wallet is in no organization", async () => {
      const { service, api, userRepository, organizationRepository, deploymentSettingRepository } = setup();
      userRepository.findById.mockResolvedValue({ id: "user-1", email: "user@example.com" } as UserOutput);
      api.v1.listNotificationChannels.mockResolvedValue({ data: [{ id: "channel-1" }] } as never);
      deploymentSettingRepository.findTenancy.mockResolvedValue(undefined);
      organizationRepository.findPersonalByUserId.mockResolvedValue(mock<OrganizationOutput>({ id: "personal-organization-1", type: "personal" }));

      await service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" });

      expect(api.v1.upsertDeploymentAlert).toHaveBeenCalledWith(expect.anything(), {
        headers: { "x-user-id": "user-1", "x-organization-id": "personal-organization-1", "x-organization-type": "personal", "x-owner-address": "akash1abc" }
      });
    });

    it("creates default channel when no channels exist, then upserts only the deployment-closed alert", async () => {
      const { service, api, userRepository } = setup();

      userRepository.findById.mockResolvedValue({ id: "user-1", email: "user@example.com" } as UserOutput);
      api.v1.listNotificationChannels.mockResolvedValueOnce({ data: [] } as never).mockResolvedValueOnce({ data: [{ id: "channel-1" }] } as never);
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);
      api.v1.upsertDeploymentAlert.mockResolvedValue({} as never);

      await service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" });

      expect(api.v1.listNotificationChannels).toHaveBeenCalledTimes(2);
      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalled();
      expect(api.v1.upsertDeploymentAlert).toHaveBeenCalledWith(
        {
          dseq: "123",
          data: {
            alerts: {
              deploymentClosed: { notificationChannelId: "channel-1", enabled: true }
            }
          }
        },
        { headers: { "x-owner-address": "akash1abc", "x-user-id": "user-1" } }
      );
    });

    it("tolerates createDefaultChannel rejection and re-fetches a channel created by a concurrent request", async () => {
      vi.useFakeTimers();
      const { service, api, userRepository, logger } = setup();

      userRepository.findById.mockResolvedValue({ id: "user-1", email: "user@example.com" } as UserOutput);
      api.v1.listNotificationChannels.mockResolvedValueOnce({ data: [] } as never).mockResolvedValueOnce({ data: [{ id: "channel-x" }] } as never);
      api.v1.createDefaultNotificationChannel.mockRejectedValue(new ApiError(409, { code: "ALREADY_EXISTS" }, "POST /v1/notification-channels/default → 409"));
      api.v1.upsertDeploymentAlert.mockResolvedValue({} as never);

      await Promise.all([service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" }), vi.runAllTimersAsync()]);

      expect(api.v1.listNotificationChannels).toHaveBeenCalledTimes(2);
      expect(api.v1.upsertDeploymentAlert).toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith(expect.objectContaining({ event: "AUTO_ENABLE_ALERT_CHANNEL_CREATE_FAILED" }));
      vi.useRealTimers();
    });

    it("uses existing channel without creating default channel", async () => {
      const { service, api, userRepository } = setup();

      userRepository.findById.mockResolvedValue({ id: "user-1", email: "user@example.com" } as UserOutput);
      api.v1.listNotificationChannels.mockResolvedValue({ data: [{ id: "channel-1" }] } as never);
      api.v1.upsertDeploymentAlert.mockResolvedValue({} as never);

      await service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" });

      expect(api.v1.listNotificationChannels).toHaveBeenCalledTimes(1);
      expect(api.v1.createDefaultNotificationChannel).not.toHaveBeenCalled();
      expect(api.v1.upsertDeploymentAlert).toHaveBeenCalled();
    });

    it("skips when user has no email", async () => {
      const { service, api, userRepository } = setup();

      userRepository.findById.mockResolvedValue({ id: "user-1", email: null } as UserOutput);

      await service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" });

      expect(api.v1.listNotificationChannels).not.toHaveBeenCalled();
      expect(api.v1.createDefaultNotificationChannel).not.toHaveBeenCalled();
      expect(api.v1.upsertDeploymentAlert).not.toHaveBeenCalled();
    });

    it("skips when user is not found", async () => {
      const { service, api, userRepository } = setup();

      userRepository.findById.mockResolvedValue(undefined);

      await service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" });

      expect(api.v1.listNotificationChannels).not.toHaveBeenCalled();
      expect(api.v1.createDefaultNotificationChannel).not.toHaveBeenCalled();
      expect(api.v1.upsertDeploymentAlert).not.toHaveBeenCalled();
    });

    it("skips when no channel found after creation", async () => {
      const { service, api, userRepository } = setup();

      userRepository.findById.mockResolvedValue({ id: "user-1", email: "user@example.com" } as UserOutput);
      api.v1.listNotificationChannels.mockResolvedValue({ data: [] } as never);
      api.v1.createDefaultNotificationChannel.mockResolvedValue({} as never);

      await service.autoEnableDeploymentAlert({ userId: "user-1", walletAddress: "akash1abc", dseq: "123" });

      expect(api.v1.createDefaultNotificationChannel).toHaveBeenCalled();
      expect(api.v1.upsertDeploymentAlert).not.toHaveBeenCalled();
    });
  });

  function setup(overrides?: {
    api?: DeepMockProxy<NotificationsApiClient>;
    apiInternal?: DeepMockProxy<NotificationsInternalApiClient>;
    userRepository?: MockProxy<UserRepository>;
    logger?: MockProxy<ReturnType<CreateLogger>>;
  }) {
    const api = overrides?.api ?? mockDeep<NotificationsApiClient>();
    const apiInternal = overrides?.apiInternal ?? mockDeep<NotificationsInternalApiClient>();
    const userRepository = overrides?.userRepository ?? mock<UserRepository>();
    const logger = overrides?.logger ?? mock<ReturnType<CreateLogger>>();
    const organizationRepository = mock<OrganizationRepository>();
    const deploymentSettingRepository = mock<DeploymentSettingRepository>();
    const verifiedEmailService = mock<VerifiedEmailService>();
    const service = new NotificationService(
      api,
      apiInternal,
      userRepository,
      organizationRepository,
      deploymentSettingRepository,
      verifiedEmailService,
      () => logger
    );

    return { service, api, apiInternal, userRepository, organizationRepository, deploymentSettingRepository, verifiedEmailService, logger };
  }
});
