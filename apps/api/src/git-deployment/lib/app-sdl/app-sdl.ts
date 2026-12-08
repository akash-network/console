import type { SDLInput } from "@akashnetwork/chain-sdk";

import { GENERATED_SERVICE_NAME } from "@src/deployment/config/sdl.config";
import { DEFAULT_MAX_PRICE } from "@src/feedback/lib/sdl-pricing/sdl-pricing";
import type { RegistryCredentials } from "../build-runner/build-runner";

export const BUILD_SERVICE_NAME = "build";

const PLACEMENT_NAME = "dcloud";
const PUBLIC_HTTP_PORT = 80;
const UNSERVED_BUILD_PORT = 8080;

export type ComputeSize = { cpu: number; memory: string; storage: string };

type BuildLeaseInput = {
  image: string;
  script: string;
  env: Record<string, string>;
  resources: ComputeSize;
  /** A build's provider sees the source, so builds only go to providers one of these auditors has signed. */
  auditors: string[];
};

type AppDeploymentInput = {
  image: string;
  credentials?: RegistryCredentials;
  env: Record<string, string>;
  port: number;
  resources: ComputeSize;
};

/** A build only reaches out, to GitHub, the registry and Console, but providers refuse a deployment that exposes no port, so it names one nothing listens on. */
export function buildLeaseSdl({ image, script, env, resources, auditors }: BuildLeaseInput): SDLInput {
  return sdlOf(
    BUILD_SERVICE_NAME,
    {
      image,
      command: ["sh", "-c"],
      args: [script],
      env: envLinesOf(env),
      expose: [{ port: UNSERVED_BUILD_PORT, as: PUBLIC_HTTP_PORT, to: [{ global: true }] }]
    },
    resources,
    { signedBy: { anyOf: auditors } }
  );
}

/** The app listens on the port buildpacks hand it through `PORT`, published as plain HTTP. */
export function appDeploymentSdl({ image, credentials, env, port, resources }: AppDeploymentInput): SDLInput {
  return sdlOf(
    GENERATED_SERVICE_NAME,
    {
      image,
      ...(credentials && { credentials }),
      env: envLinesOf({ ...env, PORT: String(port) }),
      expose: [{ port, as: PUBLIC_HTTP_PORT, to: [{ global: true }] }]
    },
    resources,
    {}
  );
}

function envLinesOf(env: Record<string, string>): string[] {
  return Object.entries(env).map(([name, value]) => `${name}=${value}`);
}

function sdlOf(
  serviceName: string,
  service: SDLInput["services"][string],
  { cpu, memory, storage }: ComputeSize,
  placement: Pick<SDLInput["profiles"]["placement"][string], "signedBy">
): SDLInput {
  return {
    version: "2.0",
    services: { [serviceName]: service },
    profiles: {
      compute: { [serviceName]: { resources: { cpu: { units: cpu }, memory: { size: memory }, storage: { size: storage } } } },
      placement: { [PLACEMENT_NAME]: { ...placement, pricing: { [serviceName]: { ...DEFAULT_MAX_PRICE } } } }
    },
    deployment: { [serviceName]: { [PLACEMENT_NAME]: { profile: serviceName, count: 1 } } }
  };
}
