import { z } from "zod";

function blankToUndefined(value: unknown): unknown {
  return value === "" ? undefined : value;
}

function optionalString() {
  return z.preprocess(blankToUndefined, z.string().optional());
}

function positiveInt(defaultValue: number, max = Number.MAX_SAFE_INTEGER) {
  return z.preprocess(blankToUndefined, z.coerce.number().int().positive().max(max).optional().default(defaultValue));
}

/** A revoked credential's last token keeps working until it expires, so this bounds how late every revocation can take effect. */
const MAX_REGISTRY_TOKEN_TTL_SECONDS = 900;

function booleanFlag() {
  return z
    .enum(["true", "false"])
    .optional()
    .default("false")
    .transform(value => value === "true");
}

const envFields = z.object({
  /** `docker` builds and runs Apps on the local Docker daemon, for development without a chain; every deployed environment runs `akash`. */
  GIT_DEPLOYMENTS_RUNTIME: z.enum(["akash", "docker"]).optional().default("akash"),
  GIT_DEPLOYMENTS_BUILDER_IMAGE: z.string().optional().default("heroku/builder:24"),
  GIT_DEPLOYMENTS_BUILD_CPU: z.coerce.number().positive().optional().default(2),
  GIT_DEPLOYMENTS_BUILD_MEMORY: z.string().optional().default("4Gi"),
  GIT_DEPLOYMENTS_BUILD_STORAGE: z.string().optional().default("20Gi"),
  GIT_DEPLOYMENTS_BUILD_TIMEOUT_MINUTES: positiveInt(30),
  GIT_DEPLOYMENTS_DEPLOY_TIMEOUT_MINUTES: positiveInt(10),
  GIT_DEPLOYMENTS_MAX_BUILD_LOG_BYTES: positiveInt(10 * 1024 * 1024),
  GIT_DEPLOYMENTS_MAX_SOURCE_KB: positiveInt(1024 * 1024),
  GIT_DEPLOYMENTS_MAX_IMAGE_MB: positiveInt(10 * 1024),
  GIT_DEPLOYMENTS_MAX_TRIAL_IMAGE_MB: positiveInt(2 * 1024),
  /** How many of an App's newest ready builds keep their image to roll back to, on top of the one production runs. */
  GIT_DEPLOYMENTS_RETAINED_IMAGES: positiveInt(5),
  /** Where builds push images, deployments pull them from, and the API reads an image's digest. */
  GIT_DEPLOYMENTS_REGISTRY_HOST: optionalString(),
  /** Pushes base images only and is never handed to a build or deployment; it must be a value the retired shared credential never used, since that one sits in old SDLs. */
  GIT_DEPLOYMENTS_REGISTRY_OPERATOR_USERNAME: optionalString(),
  GIT_DEPLOYMENTS_REGISTRY_OPERATOR_PASSWORD: optionalString(),
  GIT_DEPLOYMENTS_REGISTRY_INSECURE: booleanFlag(),
  /** Signs the tokens a registry in token auth mode accepts, with this API as its realm; token auth stays off unless the key, certificate, service and issuer are all set. */
  GIT_DEPLOYMENTS_REGISTRY_TOKEN_PRIVATE_KEY: optionalString(),
  GIT_DEPLOYMENTS_REGISTRY_TOKEN_CERTIFICATE: optionalString(),
  GIT_DEPLOYMENTS_REGISTRY_TOKEN_SERVICE: optionalString(),
  GIT_DEPLOYMENTS_REGISTRY_TOKEN_ISSUER: optionalString(),
  GIT_DEPLOYMENTS_REGISTRY_TOKEN_TTL_SECONDS: positiveInt(300, MAX_REGISTRY_TOKEN_TTL_SECONDS),
  /** A copy of the builder's run image in the registry above: a new App's first build then links its base layers instead of downloading and uploading them again. */
  GIT_DEPLOYMENTS_RUN_IMAGE: optionalString(),
  /** Where a build reports its logs and result when it cannot reach this API at `SERVER_ORIGIN`, as a build in a local container cannot. */
  GIT_DEPLOYMENTS_CALLBACK_BASE_URL: z.preprocess(blankToUndefined, z.string().url().optional()),
  GITHUB_APP_ID: optionalString(),
  GITHUB_APP_SLUG: optionalString(),
  GITHUB_APP_PRIVATE_KEY: optionalString(),
  GITHUB_APP_CLIENT_ID: optionalString(),
  GITHUB_APP_CLIENT_SECRET: optionalString(),
  GITHUB_APP_WEBHOOK_SECRET: optionalString(),
  /** Shared with the template gallery. Here it only lifts GitHub's anonymous rate limit when reading public repositories. */
  GITHUB_PAT: optionalString(),
  /** Counted per API pod, so the whole fleet can spend this times its replica count of GITHUB_PAT's hourly GitHub limit for one user. */
  GIT_DEPLOYMENTS_GITHUB_PAT_USER_REQUESTS_PER_HOUR: positiveInt(300),
  GIT_DEPLOYMENTS_GITHUB_PAT_ORGANIZATION_REQUESTS_PER_HOUR: positiveInt(1000),
  /** How long a repository read made without an installation is answered from memory, which is also how late a public repository's new commit can show up in a preview. */
  GIT_DEPLOYMENTS_GITHUB_PAT_CACHE_TTL_SECONDS: positiveInt(60),
  GITHUB_API_URL: z.string().url().optional().default("https://api.github.com"),
  GITHUB_WEB_URL: z.string().url().optional().default("https://github.com")
});

export const envSchema = envFields.superRefine((env, ctx) => {
  if (env.GIT_DEPLOYMENTS_MAX_TRIAL_IMAGE_MB > env.GIT_DEPLOYMENTS_MAX_IMAGE_MB) {
    ctx.addIssue({
      code: "custom",
      path: ["GIT_DEPLOYMENTS_MAX_TRIAL_IMAGE_MB"],
      message: `GIT_DEPLOYMENTS_MAX_TRIAL_IMAGE_MB (${env.GIT_DEPLOYMENTS_MAX_TRIAL_IMAGE_MB}) must not exceed GIT_DEPLOYMENTS_MAX_IMAGE_MB (${env.GIT_DEPLOYMENTS_MAX_IMAGE_MB}), otherwise a free trial gets a higher image size limit than a paid account`
    });
  }
});

export type GitDeploymentConfig = z.infer<typeof envSchema>;
