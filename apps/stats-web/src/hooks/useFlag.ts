import { useFlag as useUnleashFlag } from "@unleash/nextjs/client";

import { browserEnvConfig } from "@/config/browser-env.config";
import type { FeatureFlag } from "@/types/feature-flags";

const useEnabledFlag = () => true;

export const useFlag: (flag: FeatureFlag) => boolean = browserEnvConfig.NEXT_PUBLIC_UNLEASH_ENABLE_ALL ? useEnabledFlag : useUnleashFlag;
