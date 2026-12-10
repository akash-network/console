"use client";
import { Banner } from "@akashnetwork/ui/components";

import { SUPPORT_EMAIL } from "@src/config/ui.config";
import { useIsTrialUnavailable } from "@src/hooks/useIsTrialUnavailable/useIsTrialUnavailable";
import { TrialUnavailableNotice } from "./TrialUnavailableNotice";

export const DEPENDENCIES = { useIsTrialUnavailable, TrialUnavailableNotice };

export function TrialRefusedBanner({ dependencies: d = DEPENDENCIES }: { dependencies?: typeof DEPENDENCIES } = {}) {
  const isTrialUnavailable = d.useIsTrialUnavailable();

  return (
    <Banner variant="warning" role="status">
      {isTrialUnavailable ? (
        <d.TrialUnavailableNotice />
      ) : (
        <span>
          Unable to start trial. Please{" "}
          <a href={`mailto:${SUPPORT_EMAIL}`} className="font-semibold underline hover:opacity-80">
            contact support
          </a>{" "}
          for assistance.
        </span>
      )}
    </Banner>
  );
}
