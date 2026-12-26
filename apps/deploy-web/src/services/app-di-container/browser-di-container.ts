import { createProxy } from "@akashnetwork/react-query-proxy";

import { browserEnvConfig } from "@src/config/browser-env.config";
import { createAccountStatusRefusalFetch } from "@src/services/account-status-refusal/account-status-refusal";
import { createApiSdk } from "@src/services/api-sdk/createApiSdk";
import { ApiUrlService } from "@src/services/api-url/api-url.service";
import { AssistantConversationClient } from "@src/services/assistant-conversation/assistant-conversation-client";
import { AuthService } from "../auth/auth/auth.service";
import { PROXY_API_BASE_URL, withUserToken } from "../auth/auth/interceptors";
import { BrowserFavoriteProvidersService } from "../browser-favorite-providers/browser-favorite-providers.service";
import { createChildContainer } from "../container/createContainer";
import { DeploymentNameBackfillService } from "../deployment-name-backfill/deployment-name-backfill.service";
import { DeploymentStorageService } from "../deployment-storage/deployment-storage.service";
import { ProviderLookupService } from "../provider-lookup/provider-lookup.service";
import { createSessionExpiryFetch } from "../session-expiry-notifier/session-expiry-notifier.service";
import { SIGNED_IN_USER_CHANNEL_NAME, SignedInUserChannel } from "../signed-in-user-channel/signed-in-user-channel";
import { createTabOrganizationFetch } from "../tab-organization/tab-organization";
import { createTabReservationFetch } from "../tab-reservation/tab-reservation";
import { createAppRootContainer } from "./app-di-container";

const rootContainer = createAppRootContainer({
  runtimeEnv: "browser",
  BASE_API_MAINNET_URL: browserEnvConfig.NEXT_PUBLIC_BASE_API_MAINNET_URL,
  BASE_PROVIDER_PROXY_URL: browserEnvConfig.NEXT_PUBLIC_PROVIDER_PROXY_URL,
  MANAGED_WALLET_NETWORK_ID: browserEnvConfig.NEXT_PUBLIC_MANAGED_WALLET_NETWORK_ID,
  apiUrlService: () => new ApiUrlService(browserEnvConfig)
});

export const services = createChildContainer(rootContainer, {
  proxiedApiFetch: (): typeof fetch =>
    createTabOrganizationFetch(
      services.tabOrganization,
      createTabReservationFetch(
        services.tabReservation,
        createSessionExpiryFetch(services.sessionExpiryNotifier, createAccountStatusRefusalFetch(services.accountStatusRefusalNotifier))
      )
    ),
  api: () =>
    createProxy(
      createApiSdk({
        baseUrl: PROXY_API_BASE_URL,
        fetch: services.proxiedApiFetch
      })
    ),
  assistantConversation: () => new AssistantConversationClient(services.proxiedApiFetch, PROXY_API_BASE_URL),
  internalApiHttpClient: () => services.createAxios(),
  consoleApiHttpClient: () =>
    services.applyAxiosInterceptors(services.createAxios({ baseURL: services.publicConfig.NEXT_PUBLIC_BASE_API_MAINNET_URL }), {
      request: [withUserToken]
    }),
  /** TODO: https://github.com/akash-network/console/issues/1720 */
  publicConsoleApiHttpClient: () => services.applyAxiosInterceptors(services.createAxios()),
  providerLookup: () =>
    new ProviderLookupService(services.publicConsoleApiHttpClient, () => services.apiUrlService.getBaseApiUrlFor(services.networkStore.selectedNetworkId)),
  authService: () => new AuthService(services.urlService, services.internalApiHttpClient),
  deploymentLocalStorage: () => new DeploymentStorageService(localStorage, services.networkStore),
  browserFavoriteProviders: () => new BrowserFavoriteProvidersService(localStorage, services.networkStore),
  deploymentNameBackfill: () => new DeploymentNameBackfillService(),
  signedInUserChannel: () => new SignedInUserChannel(new BroadcastChannel(SIGNED_IN_USER_CHANNEL_NAME)),
  windowLocation: () => window.location,
  windowHistory: () => window.history
});
