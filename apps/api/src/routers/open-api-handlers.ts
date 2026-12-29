import { activityRouter } from "@src/activity";
import { addressRouter } from "@src/address";
import { affiliateProfileRouter, referralRouter } from "@src/affiliate";
import { apiKeysRouter, sendVerificationCodeRouter, signupRouter, verifyEmailCodeRouter } from "@src/auth";
import { bidsRouter } from "@src/bid/routes/bids/bids.router";
import { bidScreeningRouter } from "@src/bid-screening";
import {
  billingDetailsRouter,
  feeAllowancesRouter,
  firstPurchaseBonusRouter,
  getBalancesRouter,
  getWalletListRouter,
  stripeCouponsRouter,
  stripePaymentMethodsRouter,
  stripePricesRouter,
  stripeTransactionsRouter,
  stripeWebhook,
  teamReservationRouter,
  usageRouter,
  walletBalancesRouter,
  walletSettingRouter
} from "@src/billing";
import { blockPredictionRouter, blocksRouter } from "@src/block";
import { certificateRouter } from "@src/certificate/routes/certificate.router";
import { blockchainStatusRouter } from "@src/chain/routes/blockchain-status/blockchain-status.router";
import { cloudflareConnectionRouter } from "@src/cloudflare";
import { attestationRouter } from "@src/confidential-compute";
import type { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";
import {
  bmeDashboardDataRouter,
  bmeStatusHistoryRouter,
  dashboardDataRouter,
  frozenWalletsDashboardDataRouter,
  graphDataRouter,
  leasesDurationRouter,
  marketDataRouter,
  networkCapacityRouter,
  sinkDashboardDataRouter,
  sinkTransfersRouter,
  sinkUnbondingsRouter
} from "@src/dashboard";
import { configureDraftsRouter } from "@src/deployment/routes/configure-drafts/configure-drafts.router";
import { deploymentFundingConfigRouter } from "@src/deployment/routes/deployment-funding-config/deployment-funding-config.router";
import { deploymentSettingRouter } from "@src/deployment/routes/deployment-setting/deployment-setting.router";
import { deploymentsRouter } from "@src/deployment/routes/deployments/deployments.router";
import { getSDLSecretsContextRouter } from "@src/deployment/routes/get-sdl-secrets-context/get-sdl-secrets-context.router";
import { leasesRouter } from "@src/deployment/routes/leases/leases.router";
import { deploymentFailoverRouter } from "@src/failover";
import { assistantConversationRouter, assistantPrivacyRouter, feedbackRouter } from "@src/feedback";
import { appsRouter, gitDeploymentMachineCallbacksRouter, githubRouter } from "@src/git-deployment";
import { gpuRouter } from "@src/gpu";
import { gpuWaitlistRouter } from "@src/gpu-waitlist";
import { hardwareRequestRouter } from "@src/hardware-request";
import { notificationAddressConfirmationsRouter } from "@src/notifications/routes/notification-address-confirmations/notification-address-confirmations.router";
import {
  invitationsRouter,
  organizationActivitiesRouter,
  organizationInvitationsRouter,
  organizationMembersRouter,
  organizationsRouter,
  projectBudgetsRouter,
  projectMembersRouter,
  projectSpendRouter,
  projectsRouter,
  receivedInvitationsRouter
} from "@src/organization";
import { placementOptionsRouter } from "@src/placement-options";
import { pricingRouter } from "@src/pricing";
import { proposalsRouter } from "@src/proposal";
import {
  auditorsRouter,
  providerAttributesSchemaRouter,
  providerDashboardRouter,
  providerDeploymentsRouter,
  providerEarningsRouter,
  providerGraphDataRouter,
  providerJwtTokenRouter,
  providerRegionsRouter,
  providersRouter,
  providerVersionsRouter
} from "@src/provider";
import { templatesRouter } from "@src/template";
import { communityTemplatesRouter, marketplaceTemplatesRouter } from "@src/template-marketplace";
import { transactionsRouter } from "@src/transaction";
import {
  accountDeletionRouter,
  favoriteProvidersRouter,
  getCurrentUserRouter,
  productUpdateUnsubscriptionsRouter,
  registerUserRouter,
  userSettingsRouter,
  userTemplatesRouter
} from "@src/user";
import { validatorsRouter } from "@src/validator";

export const openApiHonoHandlers: OpenApiHonoHandler[] = [
  getWalletListRouter,
  walletSettingRouter,
  stripeWebhook,
  stripePricesRouter,
  stripeCouponsRouter,
  stripePaymentMethodsRouter,
  stripeTransactionsRouter,
  billingDetailsRouter,
  teamReservationRouter,
  firstPurchaseBonusRouter,
  usageRouter,
  registerUserRouter,
  getCurrentUserRouter,
  userSettingsRouter,
  userTemplatesRouter,
  accountDeletionRouter,
  productUpdateUnsubscriptionsRouter,
  sendVerificationCodeRouter,
  signupRouter,
  verifyEmailCodeRouter,
  deploymentFundingConfigRouter,
  deploymentSettingRouter,
  deploymentsRouter,
  getSDLSecretsContextRouter,
  leasesRouter,
  apiKeysRouter,
  bidsRouter,
  certificateRouter,
  getBalancesRouter,
  walletBalancesRouter,
  feeAllowancesRouter,
  providersRouter,
  auditorsRouter,
  providerAttributesSchemaRouter,
  providerRegionsRouter,
  providerDashboardRouter,
  providerEarningsRouter,
  providerVersionsRouter,
  providerGraphDataRouter,
  providerDeploymentsRouter,
  providerJwtTokenRouter,
  graphDataRouter,
  bmeDashboardDataRouter,
  bmeStatusHistoryRouter,
  sinkDashboardDataRouter,
  sinkTransfersRouter,
  sinkUnbondingsRouter,
  frozenWalletsDashboardDataRouter,
  dashboardDataRouter,
  networkCapacityRouter,
  blocksRouter,
  blockPredictionRouter,
  transactionsRouter,
  marketDataRouter,
  validatorsRouter,
  pricingRouter,
  gpuRouter,
  proposalsRouter,
  templatesRouter,
  leasesDurationRouter,
  addressRouter,
  blockchainStatusRouter,
  bidScreeningRouter,
  placementOptionsRouter,
  attestationRouter,
  hardwareRequestRouter,
  gpuWaitlistRouter,
  notificationAddressConfirmationsRouter,
  activityRouter,
  favoriteProvidersRouter,
  configureDraftsRouter,
  organizationsRouter,
  projectsRouter,
  organizationActivitiesRouter,
  organizationMembersRouter,
  organizationInvitationsRouter,
  invitationsRouter,
  receivedInvitationsRouter,
  projectMembersRouter,
  projectSpendRouter,
  projectBudgetsRouter,
  feedbackRouter,
  assistantPrivacyRouter,
  assistantConversationRouter,
  affiliateProfileRouter,
  referralRouter,
  marketplaceTemplatesRouter,
  communityTemplatesRouter,
  appsRouter,
  githubRouter,
  gitDeploymentMachineCallbacksRouter,
  deploymentFailoverRouter,
  cloudflareConnectionRouter
];
