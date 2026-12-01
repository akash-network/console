import type { SceneOrganization, SceneProject } from "./SceneKit";

export const PERSONAL: SceneOrganization = { id: "personal", name: "Joshua Meyer", isPersonal: true };
export const ACME: SceneOrganization = { id: "acme", name: "Acme Corp", hue: 252, role: "Admin" };
export const NORTHWIND: SceneOrganization = { id: "northwind", name: "Northwind Labs", hue: 160, role: "Member" };
export const HARBORLINE: SceneOrganization = { id: "harbor", name: "Harborline" };
export const TEAMS = [ACME, NORTHWIND];

export const PROJECT = {
  storefront: {
    name: "storefront",
    description: "Customer-facing shop: the Next.js web tier, its API, and the Postgres database behind it.",
    meta: "3 active · Created Oct 28, 2025",
    deployments: [{ name: "session-cache", status: "reclaiming" }, { name: "acme-storefront" }, { name: "storefront-api" }]
  },
  ai: {
    name: "ai-inference",
    description: "Self-hosted model endpoints for image generation and chat.",
    meta: "2 active · Created Dec 1, 2025",
    deployments: [{ name: "sdxl-image-api" }, { name: "support-bot" }]
  },
  media: {
    name: "media-pipeline",
    description: "GPU transcoding workers that pull render jobs off a NATS queue.",
    meta: "1 active · Created Apr 29, 2026",
    deployments: [{ name: "transcode-workers" }]
  },
  marketing: {
    name: "marketing",
    description: "acmecorp.com, the static marketing site.",
    meta: "1 active · Created May 6, 2026",
    deployments: [{ name: "acme-site" }]
  },
  playground: {
    name: "playground",
    description: "Notebooks and throwaway experiments.",
    meta: "2 active · Created Jan 30, 2026",
    deployments: [{ name: "jupyter-lab" }, { name: "hello-world" }]
  },
  checkout: { name: "checkout-api", description: "Payments API and its workers.", meta: "Empty · Created Oct 22, 2026", deployments: [] }
} satisfies Record<string, SceneProject>;

export const ACME_PROJECTS: SceneProject[] = [PROJECT.storefront, PROJECT.ai, PROJECT.media, PROJECT.marketing];
