import { createContext, useContext } from "react";

export interface UnhostableConfigurationContextValue {
  /** Screening found no provider for at least one placement; false while the check is still running or unavailable. */
  isUnhostable: boolean;
  onRequestHardware: () => void;
}

const HOSTABLE_CONFIGURATION: UnhostableConfigurationContextValue = { isUnhostable: false, onRequestHardware: () => undefined };

const UnhostableConfigurationContext = createContext<UnhostableConfigurationContextValue>(HOSTABLE_CONFIGURATION);

export const UnhostableConfigurationProvider = UnhostableConfigurationContext.Provider;

export function useUnhostableConfiguration(): UnhostableConfigurationContextValue {
  return useContext(UnhostableConfigurationContext);
}
