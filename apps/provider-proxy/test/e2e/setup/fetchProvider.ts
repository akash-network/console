import { config } from "./config";

export async function fetchProvider(
  provider: Provider,
  url: string,
  options?: {
    method?: "GET" | "POST" | "PUT" | "DELETE";
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
  }
): Promise<Response> {
  const headers = new Headers(options?.headers || {});
  headers.set("Content-Type", "application/json");
  headers.set("Accept", "application/json");
  headers.set("Connection", "close");
  const response = await fetch(config.SERVICE_BASE_URL, {
    ...options,
    method: options?.method || "POST",
    headers,
    body: JSON.stringify({
      ...options?.body,
      url: provider.hostUri + url,
      method: options?.method || "GET",
      providerAddress: provider.owner
    })
  });
  return response;
}

export async function fetchAvailableProviders(): Promise<Provider[]> {
  const response = await fetch(`${config.CONSOLE_API_BASE_URL}/v1/providers`);
  const providers = (await response.json()) as Provider[];
  return providers.filter(provider => provider.isOnline);
}

const TRUSTED_CERTIFICATE_PROBE_TIMEOUT_MS = 5_000;

export async function findProviderWithTrustedCertificate(providers: Provider[]): Promise<Provider> {
  const reachability = await Promise.all(providers.map(isReachableWithTrustedCertificate));
  const firstReachableProvider = providers.find((_, index) => reachability[index]);

  if (firstReachableProvider) {
    return firstReachableProvider;
  }

  throw new Error(`None of the ${providers.length} online providers is reachable with a publicly trusted TLS certificate`);
}

async function isReachableWithTrustedCertificate(provider: Provider): Promise<boolean> {
  try {
    const response = await fetch(`${provider.hostUri}/version`, { signal: AbortSignal.timeout(TRUSTED_CERTIFICATE_PROBE_TIMEOUT_MS) });
    return response.ok;
  } catch {
    return false;
  }
}

export interface Provider {
  owner: string;
  name: string;
  isOnline: boolean;
  hostUri: string;
}
