"use client";
import { useEffect } from "react";

import { SUPPORT_EMAIL } from "@src/config/ui.config";
import { useServices } from "@src/context/ServicesProvider";
import { useAddCredits } from "@src/hooks/useAddCredits";

const ADD_CREDITS_SHEET_DESCRIPTION = "A free trial isn't available for this account. Add credits to start deploying.";
const NOTICE_SHOWN_STORAGE_KEY = "trial_unavailable_notice_shown";
const ACTION_CLASS_NAME = "font-semibold text-inherit underline hover:opacity-80";

export const DEPENDENCIES = { useAddCredits, useServices };

/** Storage a browser refuses to open counts as a new session, so the event is sent rather than lost. */
function claimFirstShowingInSession(): boolean {
  try {
    if (window.sessionStorage.getItem(NOTICE_SHOWN_STORAGE_KEY) !== null) return false;
    window.sessionStorage.setItem(NOTICE_SHOWN_STORAGE_KEY, "1");
    return true;
  } catch {
    return true;
  }
}

/** Worded the same whatever refused the trial, so the notice tells nobody which rule they ran into. */
export function TrialUnavailableNotice({ dependencies: d = DEPENDENCIES }: { dependencies?: typeof DEPENDENCIES } = {}) {
  const openAddCredits = d.useAddCredits();
  const { analyticsService } = d.useServices();

  useEffect(
    function trackNoticeShownOncePerSession() {
      if (claimFirstShowingInSession()) analyticsService.track("trial_unavailable_notice_shown", { category: "billing" });
    },
    [analyticsService]
  );

  return (
    <span>
      A free trial isn&apos;t available for this account.{" "}
      <button
        type="button"
        className={ACTION_CLASS_NAME}
        onClick={() => openAddCredits({ initialTab: "purchase", description: ADD_CREDITS_SHEET_DESCRIPTION, context: "trial_unavailable_notice" })}
      >
        Add credits
      </button>{" "}
      to deploy, or{" "}
      <a href={`mailto:${SUPPORT_EMAIL}`} className={ACTION_CLASS_NAME}>
        contact support
      </a>{" "}
      if you think this is a mistake.
    </span>
  );
}
