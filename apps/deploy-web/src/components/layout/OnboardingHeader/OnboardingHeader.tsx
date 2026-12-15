"use client";
import type { ReactNode } from "react";

import { AkashConsoleLogo } from "@src/components/icons/AkashConsoleLogo";
import { AccountMenu } from "@src/components/layout/AccountMenu";
import { TrialRefusedBanner } from "@src/components/layout/TrialRefusedBanner/TrialRefusedBanner";
import { OrganizationSwitcher } from "@src/components/organizations/OrganizationSwitcher/OrganizationSwitcher";
import { useHasTrialRefusedBanner } from "@src/hooks/useHasTrialRefusedBanner";

export const DEPENDENCIES = { AccountMenu, OrganizationSwitcher, TrialRefusedBanner, useHasTrialRefusedBanner };

type Props = {
  children?: ReactNode;
  dependencies?: typeof DEPENDENCIES;
};

/** Shared by the onboarding picker and the fair use policy step, so accepting the policy does not shift the chrome. */
export function OnboardingHeader({ children, dependencies: d = DEPENDENCIES }: Props) {
  const hasTrialRefusedBanner = d.useHasTrialRefusedBanner();

  return (
    <>
      {hasTrialRefusedBanner && <d.TrialRefusedBanner />}
      <header className="relative flex items-center justify-between border-b border-border">
        <div className="flex h-14 w-full items-center justify-between pl-4 pr-4">
          <AkashConsoleLogo />
          <div className="flex items-center gap-2">
            {children}
            <d.OrganizationSwitcher />
            <d.AccountMenu minimal />
          </div>
        </div>
      </header>
    </>
  );
}
