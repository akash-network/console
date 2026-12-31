import { container } from "tsyringe";

import { PurgeExpiredActivitiesHandler } from "@src/activity/services/purge-expired-activities/purge-expired-activities.handler";
import { ReverseDeletedPaymentCommissionHandler } from "@src/affiliate/services/affiliate-commission/reverse-deleted-payment-commission.handler";
import { SyncAffiliateCommissionHandler } from "@src/affiliate/services/affiliate-commission/sync-affiliate-commission.handler";
import { InviteAffiliateHandler } from "@src/affiliate/services/affiliate-invitation/invite-affiliate.handler";
import { ApiKeyExpiryReminderHandler } from "@src/auth/services/api-key-expiry-reminder/api-key-expiry-reminder.handler";
import { CancelAbandonedAuthenticationHandler } from "@src/billing/services/abandoned-authentication/cancel-abandoned-authentication.handler";
import { ActivateTrialHandler } from "@src/billing/services/activate-trial/activate-trial.handler";
import { CardPaymentInvoiceHandler } from "@src/billing/services/card-payment-invoice/card-payment-invoice.handler";
import { SyncStripeCustomerEmailHandler } from "@src/billing/services/customer-email-sync/sync-stripe-customer-email.handler";
import { FollowUpTrialActivationHandler } from "@src/billing/services/follow-up-trial-activation/follow-up-trial-activation.handler";
import { GpuWinBackCheckHandler } from "@src/billing/services/gpu-win-back/gpu-win-back-check.handler";
import { ReconcileDeploymentAllowanceHandler } from "@src/billing/services/reconcile-deployment-allowance/reconcile-deployment-allowance.handler";
import { ReconcileDeploymentDepositHandler } from "@src/billing/services/reconcile-deployment-deposit/reconcile-deployment-deposit.handler";
import { WalletBalanceReloadCheckHandler } from "@src/billing/services/wallet-balance-reload-check/wallet-balance-reload-check.handler";
import { WalletCreditsExhaustedCheckHandler } from "@src/billing/services/wallet-credits-exhausted-check/wallet-credits-exhausted-check.handler";
import { WalletCreditsLowCheckHandler } from "@src/billing/services/wallet-credits-low-check/wallet-credits-low-check.handler";
import { RenewCloudflareAccessHandler } from "@src/cloudflare/services/renew-cloudflare-access/renew-cloudflare-access.handler";
import type { AppInitializer } from "@src/core/providers/app-initializer";
import { APP_INITIALIZER, ON_APP_START } from "@src/core/providers/app-initializer";
import { JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import { ApplyDeploymentUpdateHandler } from "@src/deployment/services/apply-deployment-update/apply-deployment-update.handler";
import { AutoLeaseHandler } from "@src/deployment/services/auto-lease/auto-lease.handler";
import { CloseDeploymentHandler } from "@src/deployment/services/close-deployment/close-deployment.handler";
import { CreateDeploymentHandler } from "@src/deployment/services/create-deployment/create-deployment.handler";
import { CreateLeaseHandler } from "@src/deployment/services/create-lease/create-lease.handler";
import { DeleteUnbackedDeploymentSettingHandler } from "@src/deployment/services/delete-unbacked-deployment-setting/delete-unbacked-deployment-setting.handler";
import { DetectLeaseGpusHandler } from "@src/deployment/services/detect-lease-gpus/detect-lease-gpus.handler";
import { ExpireConfigureDraftHandler } from "@src/deployment/services/expire-configure-draft/expire-configure-draft.handler";
import { MoveDeploymentAlertsHandler } from "@src/deployment/services/move-deployment-alerts/move-deployment-alerts.handler";
import { ReconcileDeploymentCloseHandler } from "@src/deployment/services/reconcile-deployment-close/reconcile-deployment-close.handler";
import { ReconcileDeploymentCreateHandler } from "@src/deployment/services/reconcile-deployment-create/reconcile-deployment-create.handler";
import { ReconcileDeploymentUpdateHandler } from "@src/deployment/services/reconcile-deployment-update/reconcile-deployment-update.handler";
import { ReconcileLeaseCreateHandler } from "@src/deployment/services/reconcile-lease-create/reconcile-lease-create.handler";
import { ReconcileManagedTxHandler } from "@src/deployment/services/reconcile-managed-tx/reconcile-managed-tx.handler";
import { RecordDeploymentSettingHandler } from "@src/deployment/services/record-deployment-setting/record-deployment-setting.handler";
import { RecordLeaseGpuOffersHandler } from "@src/deployment/services/record-lease-gpu-offers/record-lease-gpu-offers.handler";
import { RecordUnmetGpuScreeningHandler } from "@src/deployment/services/record-unmet-gpu-screening/record-unmet-gpu-screening.handler";
import { RecordUserGpuBidsHandler } from "@src/deployment/services/record-user-gpu-bids/record-user-gpu-bids.handler";
import { ScreenUserGpuDeploymentHandler } from "@src/deployment/services/screen-user-gpu-deployment/screen-user-gpu-deployment.handler";
import { AdvanceFailoverHandler } from "@src/failover/services/advance-failover/advance-failover.handler";
import { UpdateFailoverDnsHandler } from "@src/failover/services/update-failover-dns/update-failover-dns.handler";
import { WatchFailoversHandler } from "@src/failover/services/watch-failovers/watch-failovers.handler";
import { ClassifyConversationHandler } from "@src/feedback/services/classify-conversation/classify-conversation.handler";
import { ClassifyFeedbackHandler } from "@src/feedback/services/classify-feedback/classify-feedback.handler";
import { ClassifyProblemReportHandler } from "@src/feedback/services/classify-problem-report/classify-problem-report.handler";
import { NotifyAssistantUserBlockHandler } from "@src/feedback/services/notify-assistant-user-block/notify-assistant-user-block.handler";
import { NotifyProblemReportHandler } from "@src/feedback/services/notify-problem-report/notify-problem-report.handler";
import { SweepFeedbackHandler } from "@src/feedback/services/sweep-feedback/sweep-feedback.handler";
import { AdvanceAppBuildHandler } from "@src/git-deployment/services/advance-app-build/advance-app-build.handler";
import { PruneAppImagesHandler } from "@src/git-deployment/services/prune-app-images/prune-app-images.handler";
import { QueuePushedAppBuildHandler } from "@src/git-deployment/services/queue-pushed-app-build/queue-pushed-app-build.handler";
import { ConfirmGpuPoolsHandler } from "@src/gpu-waitlist/services/confirm-gpu-pools/confirm-gpu-pools.handler";
import { GpuAvailableNoticeHandler } from "@src/gpu-waitlist/services/gpu-available-notice/gpu-available-notice.handler";
import { AskStillWantedHandler } from "@src/gpu-waitlist/services/still-wanted/ask-still-wanted.handler";
import { ExpireGpuAlertHandler } from "@src/gpu-waitlist/services/still-wanted/expire-gpu-alert.handler";
import { WatchGpuWaitlistsHandler } from "@src/gpu-waitlist/services/watch-gpu-waitlists/watch-gpu-waitlists.handler";
import { HardwareRequestAcceptedNoticeHandler } from "@src/hardware-request/services/hardware-request-accepted-notice/hardware-request-accepted-notice.handler";
import { HardwareRequestApprovalRequestHandler } from "@src/hardware-request/services/hardware-request-approval-request/hardware-request-approval-request.handler";
import { HardwareRequestEmailHandler } from "@src/hardware-request/services/hardware-request-email/hardware-request-email.handler";
import { HardwareRequestFunnelHandler } from "@src/hardware-request/services/hardware-request-funnel/hardware-request-funnel.handler";
import { HardwareRequestReceivedNoticeHandler } from "@src/hardware-request/services/hardware-request-received-notice/hardware-request-received-notice.handler";
import { HardwareRequestResponseTargetHandler } from "@src/hardware-request/services/hardware-request-response-target/hardware-request-response-target.handler";
import { HardwareRequestSlackAlertHandler } from "@src/hardware-request/services/hardware-request-slack-alert/hardware-request-slack-alert.handler";
import { HardwareRequestStatusNotificationHandler } from "@src/hardware-request/services/hardware-request-status-notification/hardware-request-status-notification.handler";
import { HardwareRequestWithdrawnNoticeHandler } from "@src/hardware-request/services/hardware-request-withdrawn-notice/hardware-request-withdrawn-notice.handler";
import { NotificationHandler } from "@src/notifications/services/notification-handler/notification.handler";
import { AdminAccessRequestEmailHandler } from "@src/organization/services/admin-access-request-email/admin-access-request-email.handler";
import { StopTeamAlertsToDepartedMemberHandler } from "@src/organization/services/departed-member-alerts/stop-team-alerts-to-departed-member.handler";
import { OrganizationInvitationEmailHandler } from "@src/organization/services/organization-invitation-email/organization-invitation-email.handler";
import { ProjectBudgetAlertHandler } from "@src/organization/services/project-budget-alert/project-budget-alert.handler";
import { PurgeOrganizationInvitationEmailsHandler } from "@src/organization/services/purge-organization-invitation-emails/purge-organization-invitation-emails.handler";
import { TeamOrganizationDeletedHandler } from "@src/organization/services/team-organization-deleted/team-organization-deleted.handler";
import { CheckTemplateDeploymentStillRunningHandler } from "@src/template-marketplace/services/check-template-deployment-still-running/check-template-deployment-still-running.handler";
import { NotifyTemplatePublishersHandler } from "@src/template-marketplace/services/notify-template-publishers/notify-template-publishers.handler";
import { RecomputeTemplateScoresHandler } from "@src/template-marketplace/services/recompute-template-scores/recompute-template-scores.handler";
import { ResolveTemplateVersionImageDigestsHandler } from "@src/template-marketplace/services/resolve-template-version-image-digests/resolve-template-version-image-digests.handler";
import { ScheduleMissedTemplateWeekChecksHandler } from "@src/template-marketplace/services/schedule-missed-template-week-checks/schedule-missed-template-week-checks.handler";
import { SendTemplatePublisherDigestHandler } from "@src/template-marketplace/services/send-template-publisher-digest/send-template-publisher-digest.handler";
import { TemplateModerationRecordedHandler } from "@src/template-marketplace/services/template-moderation-recorded/template-moderation-recorded.handler";
import { WatchPopularTemplateImagesHandler } from "@src/template-marketplace/services/watch-popular-template-images/watch-popular-template-images.handler";
import { AccountStatusChangedHandler } from "@src/user/services/account-status-changed/account-status-changed.handler";
import { ApplyAccountTerminationHandler } from "@src/user/services/apply-account-termination/apply-account-termination.handler";
import { CloseAccountDeploymentsHandler } from "@src/user/services/close-account-deployments/close-account-deployments.handler";
import { NotifyAccountStatusChangeHandler } from "@src/user/services/notify-account-status-change/notify-account-status-change.handler";
import { PurgeDeletedAccountHandler } from "@src/user/services/purge-deleted-account/purge-deleted-account.handler";
import { AlertSanctionedRegionAccessHandler } from "@src/user/services/sanctioned-region-alert/sanctioned-region-alert.handler";
import { BlockEmailDomainOfHeldSignupHandler } from "@src/workload-abuse/services/block-email-domain-of-held-signup/block-email-domain-of-held-signup.handler";
import { BlockEmailDomainOfTerminatedAccountHandler } from "@src/workload-abuse/services/block-email-domain-of-terminated-account/block-email-domain-of-terminated-account.handler";
import { BlockEmailDomainOfWalletHandler } from "@src/workload-abuse/services/block-email-domain-of-wallet/block-email-domain-of-wallet.handler";
import { DailySignupSummaryHandler } from "@src/workload-abuse/services/daily-signup-summary/daily-signup-summary.handler";
import { EnforceTrialAbuseHandler } from "@src/workload-abuse/services/enforce-trial-abuse/enforce-trial-abuse.handler";
import { LockBlockedDomainWalletHandler } from "@src/workload-abuse/services/lock-blocked-domain-wallet/lock-blocked-domain-wallet.handler";
import { ProbeTrialDeploymentHandler } from "@src/workload-abuse/services/probe-trial-deployment/probe-trial-deployment.handler";
import { ReviewDeviceTrialHoldHandler } from "@src/workload-abuse/services/review-device-trial-hold/review-device-trial-hold.handler";
import { ReviewNewEmailDomainSignupsHandler } from "@src/workload-abuse/services/review-new-email-domain-signups/review-new-email-domain-signups.handler";
import { ReviewRefusedTrialHandler } from "@src/workload-abuse/services/review-refused-trial/review-refused-trial.handler";
import { ReviewTrialAfterRefusedSignupHandler } from "@src/workload-abuse/services/review-trial-after-refused-signup/review-trial-after-refused-signup.handler";
import { ReviewTrialSignupHandler } from "@src/workload-abuse/services/review-trial-signup/review-trial-signup.handler";
import { SendYearRecapHandler } from "@src/year-recap/services/year-recap-send/send-year-recap.handler";
import { AutoRechargeSucceededHandler } from "../services/auto-recharge-succeeded/auto-recharge-succeeded.handler";
import { CloseExpiredDeploymentHandler } from "../services/close-expired-deployment/close-expired-deployment.handler";
import { CloseTrialDeploymentHandler } from "../services/close-trial-deployment/close-trial-deployment.handler";
import { CloseUnreachableProviderDeploymentHandler } from "../services/close-unreachable-provider-deployment/close-unreachable-provider-deployment.handler";
import { CreditsAddedSlackAlertHandler } from "../services/credits-added-slack-alert/credits-added-slack-alert.handler";
import { EnableDeploymentAlertHandler } from "../services/enable-deployment-alert/enable-deployment-alert.handler";
import { FirstPurchaseBonusGrantedHandler } from "../services/first-purchase-bonus-granted/first-purchase-bonus-granted.handler";
import { FirstPurchaseBonusWindowOpenedHandler } from "../services/first-purchase-bonus-window-opened/first-purchase-bonus-window-opened.handler";
import { FirstPurchaseBonusWindowReminderHandler } from "../services/first-purchase-bonus-window-reminder/first-purchase-bonus-window-reminder.handler";
import { FundDeploymentHandler } from "../services/fund-deployment/fund-deployment.handler";
import { FundDrainingDeploymentsHandler } from "../services/fund-draining-deployments/fund-draining-deployments.handler";
import { ManagedDeploymentLeaseCreatedHandler } from "../services/managed-deployment-lease-created/managed-deployment-lease-created.handler";
import { TrialDeploymentLeaseCreatedHandler } from "../services/trial-deployment-lease-created/trial-deployment-lease-created.handler";
import { TrialStartedHandler } from "../services/trial-started/trial-started.handler";
import { WarnTrialDeploymentClosingHandler } from "../services/warn-trial-deployment-closing/warn-trial-deployment-closing.handler";

/** Exported because enqueuing needs the queue to exist, and functional tests boot the app without running its initializers. */
export async function startJobQueues(): Promise<void> {
  const jobQueueManager = container.resolve(JobQueueService);
  await jobQueueManager.setup();
  await jobQueueManager.registerHandlers([
    container.resolve(TrialStartedHandler),
    container.resolve(NotificationHandler),
    container.resolve(CloseTrialDeploymentHandler),
    container.resolve(WarnTrialDeploymentClosingHandler),
    container.resolve(CloseExpiredDeploymentHandler),
    container.resolve(CloseUnreachableProviderDeploymentHandler),
    container.resolve(TrialDeploymentLeaseCreatedHandler),
    container.resolve(EnableDeploymentAlertHandler),
    container.resolve(FundDeploymentHandler),
    container.resolve(FundDrainingDeploymentsHandler),
    container.resolve(WalletBalanceReloadCheckHandler),
    container.resolve(WalletCreditsLowCheckHandler),
    container.resolve(WalletCreditsExhaustedCheckHandler),
    container.resolve(FirstPurchaseBonusGrantedHandler),
    container.resolve(FirstPurchaseBonusWindowOpenedHandler),
    container.resolve(FirstPurchaseBonusWindowReminderHandler),
    container.resolve(AutoRechargeSucceededHandler),
    container.resolve(CreditsAddedSlackAlertHandler),
    container.resolve(CardPaymentInvoiceHandler),
    container.resolve(ActivateTrialHandler),
    container.resolve(FollowUpTrialActivationHandler),
    container.resolve(DeleteUnbackedDeploymentSettingHandler),
    container.resolve(CloseDeploymentHandler),
    container.resolve(ReconcileDeploymentCloseHandler),
    container.resolve(CreateDeploymentHandler),
    container.resolve(ReconcileDeploymentCreateHandler),
    container.resolve(ApplyDeploymentUpdateHandler),
    container.resolve(ReconcileDeploymentUpdateHandler),
    container.resolve(CreateLeaseHandler),
    container.resolve(ReconcileLeaseCreateHandler),
    container.resolve(AutoLeaseHandler),
    container.resolve(RecordDeploymentSettingHandler),
    container.resolve(ReconcileManagedTxHandler),
    container.resolve(ReconcileDeploymentDepositHandler),
    container.resolve(ReconcileDeploymentAllowanceHandler),
    container.resolve(ProjectBudgetAlertHandler),
    container.resolve(ProbeTrialDeploymentHandler),
    container.resolve(DetectLeaseGpusHandler),
    container.resolve(RecordLeaseGpuOffersHandler),
    container.resolve(ManagedDeploymentLeaseCreatedHandler),
    container.resolve(GpuWinBackCheckHandler),
    container.resolve(CheckTemplateDeploymentStillRunningHandler),
    container.resolve(TemplateModerationRecordedHandler),
    container.resolve(NotifyTemplatePublishersHandler),
    container.resolve(ResolveTemplateVersionImageDigestsHandler),
    container.resolve(WatchPopularTemplateImagesHandler),
    container.resolve(RecomputeTemplateScoresHandler),
    container.resolve(ScheduleMissedTemplateWeekChecksHandler),
    container.resolve(SendTemplatePublisherDigestHandler),
    container.resolve(EnforceTrialAbuseHandler),
    container.resolve(LockBlockedDomainWalletHandler),
    container.resolve(BlockEmailDomainOfWalletHandler),
    container.resolve(BlockEmailDomainOfHeldSignupHandler),
    container.resolve(BlockEmailDomainOfTerminatedAccountHandler),
    container.resolve(ReviewTrialSignupHandler),
    container.resolve(ReviewRefusedTrialHandler),
    container.resolve(ReviewNewEmailDomainSignupsHandler),
    container.resolve(ReviewDeviceTrialHoldHandler),
    container.resolve(ReviewTrialAfterRefusedSignupHandler),
    container.resolve(DailySignupSummaryHandler),
    container.resolve(GpuAvailableNoticeHandler),
    container.resolve(WatchGpuWaitlistsHandler),
    container.resolve(WatchFailoversHandler),
    container.resolve(AdvanceFailoverHandler),
    container.resolve(UpdateFailoverDnsHandler),
    container.resolve(RenewCloudflareAccessHandler),
    container.resolve(ConfirmGpuPoolsHandler),
    container.resolve(AskStillWantedHandler),
    container.resolve(ExpireGpuAlertHandler),
    container.resolve(HardwareRequestEmailHandler),
    container.resolve(HardwareRequestReceivedNoticeHandler),
    container.resolve(HardwareRequestSlackAlertHandler),
    container.resolve(HardwareRequestStatusNotificationHandler),
    container.resolve(HardwareRequestWithdrawnNoticeHandler),
    container.resolve(HardwareRequestAcceptedNoticeHandler),
    container.resolve(HardwareRequestApprovalRequestHandler),
    container.resolve(HardwareRequestResponseTargetHandler),
    container.resolve(HardwareRequestFunnelHandler),
    container.resolve(PurgeDeletedAccountHandler),
    container.resolve(AccountStatusChangedHandler),
    container.resolve(CloseAccountDeploymentsHandler),
    container.resolve(ApplyAccountTerminationHandler),
    container.resolve(NotifyAccountStatusChangeHandler),
    container.resolve(AlertSanctionedRegionAccessHandler),
    container.resolve(ExpireConfigureDraftHandler),
    container.resolve(OrganizationInvitationEmailHandler),
    container.resolve(AdminAccessRequestEmailHandler),
    container.resolve(PurgeOrganizationInvitationEmailsHandler),
    container.resolve(TeamOrganizationDeletedHandler),
    container.resolve(MoveDeploymentAlertsHandler),
    container.resolve(StopTeamAlertsToDepartedMemberHandler),
    container.resolve(PurgeExpiredActivitiesHandler),
    container.resolve(ApiKeyExpiryReminderHandler),
    container.resolve(ScreenUserGpuDeploymentHandler),
    container.resolve(RecordUserGpuBidsHandler),
    container.resolve(RecordUnmetGpuScreeningHandler),
    container.resolve(ClassifyFeedbackHandler),
    container.resolve(ClassifyConversationHandler),
    container.resolve(ClassifyProblemReportHandler),
    container.resolve(NotifyProblemReportHandler),
    container.resolve(NotifyAssistantUserBlockHandler),
    container.resolve(SweepFeedbackHandler),
    container.resolve(SyncAffiliateCommissionHandler),
    container.resolve(ReverseDeletedPaymentCommissionHandler),
    container.resolve(CancelAbandonedAuthenticationHandler),
    container.resolve(InviteAffiliateHandler),
    container.resolve(SyncStripeCustomerEmailHandler),
    container.resolve(AdvanceAppBuildHandler),
    container.resolve(QueuePushedAppBuildHandler),
    container.resolve(PruneAppImagesHandler),
    container.resolve(SendYearRecapHandler)
  ]);
}

container.register(APP_INITIALIZER, {
  useValue: {
    [ON_APP_START]: startJobQueues
  } satisfies AppInitializer
});
