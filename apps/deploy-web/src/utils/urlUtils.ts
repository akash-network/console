import type { GallerySort, GallerySource } from "@src/components/templates/communityGallery/galleryView";
import { DEFAULT_GALLERY_SORT, DEFAULT_GALLERY_SOURCE } from "@src/components/templates/communityGallery/galleryView";
import { UrlReturnToStack } from "@src/hooks/useReturnTo/UrlReturnToStack";
import type { FaqAnchorType } from "@src/pages/faq";
import networkStore from "@src/store/networkStore";

export type ConfigureDeploymentParams = {
  dseq?: string | number;
  templateId?: string;
  userTemplateId?: string;
  templateVersion?: number;
  sdlStrategy?: "default" | "edit";
  bidStrategy?: "auto" | "select";
  draftId?: string;
  vm?: boolean;
  exampleImage?: boolean;
  gpuVendor?: string;
  gpuModel?: string;
  gpuCount?: number;
  gpuMemory?: string;
  gpuInterface?: string;
  org?: string;
  reservation?: string;
};

export const domainName = "https://console.akash.network";
export function getBaseUrl(): string {
  if (typeof window !== "undefined") {
    return window.location.origin;
  }
  return domainName;
}

type ReturnableOptions = { returnTo?: string };
const getSafeCurrentLocation = (preferredLocation?: string, fallbackLocation: string = "/") => {
  if (preferredLocation) {
    return preferredLocation;
  }

  if (typeof window !== "undefined") {
    return `${window.location.pathname}${window.location.search}`;
  }

  return fallbackLocation;
};

const getSafeReturnableUrl = (destination: string, currentLocation?: string, extraReturnToParams: Record<string, string> = {}) =>
  UrlReturnToStack.createReturnable(getSafeCurrentLocation(currentLocation), destination, { extraQueryParams: extraReturnToParams });

export const UrlService = {
  home: () => "/deployments",
  getStarted: () => "/get-started",

  priceCompare: () => "/price-compare",
  analytics: () => "/analytics",
  graph: (snapshot: string) => `/graph/${snapshot}`,
  providerGraph: (snapshot: string) => `/provider-graph/${snapshot}`,
  priceCompareCustom: (cpu: number, memory: number, storage: number, memoryUnit: string, storageUnit: string) =>
    `/price-compare${appendSearchParams({ cpu, memory, storage, memoryUnit, storageUnit })}`,
  contact: () => "/contact",
  faq: (q?: FaqAnchorType) => `/faq${q ? "#" + q : ""}`,
  privacyPolicy: () => "/privacy-policy",
  termsOfService: () => "/terms-of-service",
  prohibitedUse: () => "/terms-of-service#prohibited-use",

  // User
  userSettings: () => "/user/settings",
  userApiKeys: () => "/user/api-keys",
  userFavorites: () => `/user/settings/favorites`,
  userProfile: (username: string) => `/profile/${username}`,
  usage: () => "/usage",
  reservation: (id?: string) => `/reservation${appendSearchParams({ id })}`,
  billing: ({ openPayment, setupAutoTopUp }: { openPayment?: boolean; setupAutoTopUp?: boolean } = {}) =>
    `/billing${appendSearchParams({ openPayment, setupAutoTopUp })}`,
  referrals: () => "/referrals",
  /** @deprecated use .newLogin instead */
  login: () => "/api/auth/login",
  /** @deprecated use .newSignup instead */
  signup: () => "/api/auth/signup",
  newLogin: ({ returnTo }: ReturnableOptions = {}) => getSafeReturnableUrl(`/login${appendSearchParams({ tab: "login" })}`, returnTo),
  newSignup: ({ returnTo, ...extraReturnToParams }: ReturnableOptions & Record<string, string> = {}) =>
    getSafeReturnableUrl(`/login${appendSearchParams({ tab: "signup" })}`, returnTo, extraReturnToParams),
  logout: () => "/api/auth/logout",
  template: (id: string) => `/template/${id}`,
  templatePreviewImage: (id: string) => `/api/og/template/${id}`,
  templatePublisherPreviewImage: (handle: string) => `/api/og/template-publisher/${encodeURIComponent(handle)}`,

  // Deploy
  onboardingPicker: ({ redeemCoupon, intent }: { redeemCoupon?: boolean; intent?: string } = {}) =>
    `/onboarding${appendSearchParams({ redeemCoupon, intent })}`,
  deploymentList: () => `/deployments`,
  gpuRequest: (id: string) => `/gpu-requests/${id}`,
  activity: () => "/activity",
  deploymentDetails: (dseq: string, tab?: string, logsMode?: string, reservation?: string) =>
    `/deployments/${dseq}${appendSearchParams({ tab, logsMode, reservation })}`,
  templates: (category?: string | null, search?: string, view: { source?: GallerySource; sort?: GallerySort; reservation?: string } = {}) =>
    `/templates${appendSearchParams({
      category,
      search,
      source: view.source === DEFAULT_GALLERY_SOURCE ? undefined : view.source,
      sort: view.sort === DEFAULT_GALLERY_SORT ? undefined : view.sort,
      reservation: view.reservation
    })}`,
  templateDetails: (templateId: string, { reservation }: { reservation?: string } = {}) => `/templates/${templateId}${appendSearchParams({ reservation })}`,
  myTemplates: () => "/templates/mine",
  templatePublisher: (handle: string, view: { search?: string; sort?: GallerySort } = {}) =>
    `/template-publishers/${encodeURIComponent(handle)}${appendSearchParams({ search: view.search, sort: view.sort === DEFAULT_GALLERY_SORT ? undefined : view.sort })}`,
  providers: (sort?: string) => `/providers${appendSearchParams({ sort })}`,
  providerDetail: (owner: string) => `/providers/${owner}${appendSearchParams({ network: networkStore.selectedNetworkId })}`,
  alerts: () => "/alerts",
  gpuRequests: () => "/gpu-requests",
  newGpuRequestForReservation: (reservationId: string) => `/gpu-requests/new${appendSearchParams({ reservation: reservationId })}`,
  importApp: ({ projectId }: { projectId?: string } = {}) => `/apps/new${appendSearchParams({ projectId })}`,
  app: (appId: string) => `/apps/${appId}`,
  appDeployment: (appId: string, buildId: string) => `/apps/${appId}/deployments/${buildId}`,

  // Organizations
  organizationSettings: () => "/organization",
  members: () => "/members",
  invitations: () => "/invitations",
  projects: ({ intent }: { intent?: "tools" } = {}) => `/projects${appendSearchParams({ intent })}`,
  project: (projectId: string) => `/projects/${projectId}`,

  newDeployment: ({ projectId, reservation }: { projectId?: string; reservation?: string } = {}) =>
    `/new-deployment${appendSearchParams({ projectId, reservation })}`,

  configureDeployment: (params: ConfigureDeploymentParams = {}) => {
    const {
      dseq,
      templateId,
      userTemplateId,
      templateVersion,
      sdlStrategy,
      bidStrategy,
      draftId,
      vm,
      exampleImage,
      gpuVendor,
      gpuModel,
      gpuCount,
      gpuMemory,
      gpuInterface,
      org,
      reservation
    } = params;
    const base = dseq ? `/new-deployment/configure/${dseq}` : "/new-deployment/configure";
    return `${base}${appendSearchParams({
      templateId,
      userTemplateId,
      templateVersion,
      "sdl-strategy": sdlStrategy,
      "bid-strategy": bidStrategy,
      draftId,
      vm,
      exampleImage,
      gpuVendor,
      gpuModel,
      gpuCount,
      gpuMemory,
      gpuInterface,
      org,
      reservation
    })}`;
  },

  configureTemplate: (params: {
    mode: "new" | "edit";
    userTemplateId?: string;
    draftId?: string;
    copyFromTemplateId?: string;
    copyFromVersion?: number;
    baseVersion?: number;
    sourceDseq?: string;
  }) => {
    const { mode, userTemplateId, draftId, copyFromTemplateId, copyFromVersion, baseVersion, sourceDseq } = params;
    return `/new-deployment/configure${appendSearchParams({ templateMode: mode, userTemplateId, draftId, copyFromTemplateId, copyFromVersion, baseVersion, sourceDseq })}`;
  }
};

export function appendSearchParams(params: { [key: string]: string | number | boolean | null | undefined } = {}) {
  const urlParams = new URLSearchParams("");
  Object.keys(params).forEach(p => {
    const value = params[p];
    if (value) {
      urlParams.set(p, value.toString());
    }
  });

  const res = urlParams.toString();

  return res ? `?${res}` : res;
}

export function removeEmptyFilters(obj: { [key: string]: string }) {
  const copy = { ...obj };
  Object.keys(copy).forEach(key => {
    if (copy[key] === "*") {
      delete copy[key];
    }
  });

  return copy;
}

export function handleDocClick(ev: React.MouseEvent<any>, url: string): void {
  ev.preventDefault();

  window.open(url, "_blank");
}
