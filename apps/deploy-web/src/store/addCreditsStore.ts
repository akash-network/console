import type { ReactNode } from "react";
import { atom } from "jotai";

import type { AddCreditsTab } from "@src/components/billing-usage/AddCreditsTabs/AddCreditsTabs";

/** A GPU the free trial can't deploy on, priced when its price is known. */
export type TrialGpuPick = {
  hourlyPriceUsd?: number;
  /** Market GPU prices leave out CPU, memory and storage, while the picked bids cover the whole deployment. */
  isGpuOnlyPrice?: boolean;
};

export type AddCreditsRequest = {
  initialTab?: AddCreditsTab;
  description?: ReactNode;
  deploymentDailyCostUsd?: number;
  /** Set when a trial opens the sheet over a GPU, so the sheet says what it costs and keeps a way back to the trial. */
  trialGpu?: TrialGpuPick;
  /** Set when no provider can host the configuration the user is on, so the sheet says so before they pay for it. */
  isUnhostable?: boolean;
  /** Where the sheet was opened from; sent with its lifecycle events for funnel segmentation. */
  context?: string;
  nextStepLabel?: string;
  /** On unless `nextStepLabel` is set; off where the user is mid-task, so a purchase never offers to deploy something else. */
  suggestFirstDeployment?: boolean;
  /** Runs once a purchase is confirmed in the balance, never on a cancel or a coupon (whose credits can still be settling), so the call site can pick up where the user left off. */
  onCreditsAdded?: () => void;
};

/**
 * The pending request to open the app-wide Add Credits sheet. An atom rather than a context because the
 * insufficient-funds snackbar renders in notistack's portal, above every provider that could host the sheet.
 */
export const addCreditsRequestAtom = atom<AddCreditsRequest | null>(null);
