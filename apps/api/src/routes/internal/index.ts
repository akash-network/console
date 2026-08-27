import { internalActivityRouter } from "@src/activity";
import { approveAffiliateRouter, revokeAffiliateRouter } from "@src/affiliate";
import { internalReservationWalletRouter } from "@src/billing/routes/reservation-wallet/internal-reservation-wallet.router";
import type { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";
import { leasesDurationInternalRouter } from "@src/dashboard";
import { internalDeploymentNameRouter } from "@src/deployment/routes/deployment-name/internal-deployment-name.router";
import { internalUnmetDemandRouter } from "@src/deployment/routes/unmet-demand/internal-unmet-demand.router";
import { getGpuPricesInternalRouter, internalGpuMarketRouter, listGpuModelsInternalRouter, listGpusInternalRouter } from "@src/gpu";
import { internalGpuWaitlistRouter } from "@src/gpu-waitlist";
import { internalHardwareRequestRouter } from "@src/hardware-request/routes/internal-hardware-request.router";
import emailDomainCheck from "./email-domain-check";
import financial from "./financial";
import providerVerificationTierDemotions from "./providerVerificationTierDemotions";
import refusedSignups from "./refused-signups";

export const internalOpenApiHonoHandlers: OpenApiHonoHandler[] = [
  emailDomainCheck,
  refusedSignups,
  internalActivityRouter,
  internalDeploymentNameRouter,
  internalHardwareRequestRouter,
  internalReservationWalletRouter,
  internalGpuMarketRouter,
  internalGpuWaitlistRouter,
  internalUnmetDemandRouter,
  approveAffiliateRouter,
  revokeAffiliateRouter,
  listGpusInternalRouter,
  listGpuModelsInternalRouter,
  leasesDurationInternalRouter,
  getGpuPricesInternalRouter
];

export default [financial, providerVerificationTierDemotions];
