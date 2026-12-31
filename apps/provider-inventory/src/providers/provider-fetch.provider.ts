import type { InjectionToken } from "tsyringe";
import { container, instanceCachingFactory } from "tsyringe";

import { createProviderFetch, type ProviderFetch } from "@src/lib/provider-fetch/provider-fetch";

export const PROVIDER_FETCH = Symbol("PROVIDER_FETCH") as InjectionToken<ProviderFetch>;

container.register(PROVIDER_FETCH, { useFactory: instanceCachingFactory(() => createProviderFetch()) });
