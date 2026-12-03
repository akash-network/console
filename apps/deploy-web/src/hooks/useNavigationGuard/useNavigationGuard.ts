import { useCallback, useMemo, useState } from "react";
import { usePopup } from "@akashnetwork/ui/context";
import type { NavigationGuard } from "next-navigation-guard";
import { useNavigationGuard as useNavigationGuardOriginal } from "next-navigation-guard";

const DEPENDENCIES = {
  useNavigationGuard: useNavigationGuardOriginal,
  usePopup
};

const DEFAULT_MESSAGE = "You have unsaved changes. Are you sure you want to leave?";

export type NavigationGuardParams = Parameters<NavigationGuard>[0];

export type UseNavigationGuardOptions = {
  enabled?: boolean;
  message?: string;
  /** Runs on page unloads too, where no confirm dialog can be awaited, so it must answer synchronously. */
  skipWhen?: (params: NavigationGuardParams) => boolean;
  dependencies?: typeof DEPENDENCIES;
};

export const useNavigationGuard = ({ enabled, message, skipWhen, dependencies: d = DEPENDENCIES }: UseNavigationGuardOptions = {}) => {
  const { confirm } = d.usePopup();
  const [isToggleEnabled, setIsToggleEnabled] = useState(enabled);
  const isEnabled = enabled ?? isToggleEnabled;

  const guardsNavigation = useCallback((params: NavigationGuardParams) => !!isEnabled && !skipWhen?.(params), [isEnabled, skipWhen]);

  d.useNavigationGuard({
    enabled: guardsNavigation,
    confirm: () => confirm(message || DEFAULT_MESSAGE)
  });

  return useMemo(
    () => ({
      toggle: (options: { hasChanges: boolean } | boolean) => {
        if (typeof enabled === "undefined") {
          setIsToggleEnabled(typeof options === "boolean" ? options : options.hasChanges);
        } else {
          console.warn("can't toggle enabled state when enabled prop is provided");
        }
      }
    }),
    [enabled]
  );
};
