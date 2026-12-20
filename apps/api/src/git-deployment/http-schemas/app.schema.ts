import { z } from "@hono/zod-openapi";

import { READINESS_CODES, READINESS_SEVERITIES } from "../lib/assess-readiness/assess-readiness";
import { parseRootDirectory } from "../lib/root-directory/root-directory";
import {
  appBuildStatusEnum,
  appBuildTriggerEnum,
  MAX_APP_NAME_LENGTH,
  MAX_BRANCH_NAME_LENGTH,
  MAX_REPOSITORY_NAME_LENGTH,
  MAX_ROOT_DIRECTORY_LENGTH
} from "../model-schemas";

export const MAX_APP_ENV_VARIABLES = 1000;
export const MAX_APP_ENV_BYTES = 64 * 1024;
/** A build writes each name as one file name, which the filesystem caps at 255 bytes. */
export const MAX_APP_ENV_NAME_LENGTH = 255;

const RepositorySchema = z.string().trim().min(1).max(MAX_REPOSITORY_NAME_LENGTH).openapi({
  description: "A GitHub repository, as `owner/name` or as its `https://github.com/owner/name` address.",
  example: "akash-network/console"
});

const GithubInstallationIdSchema = z.string().uuid().openapi({
  description: "The connected GitHub installation that can read the repository. Leave out for a public repository, which then gets no automatic deploys."
});

const BranchSchema = z.string().trim().min(1).max(MAX_BRANCH_NAME_LENGTH);

const EnvNameSchema = z
  .string()
  .max(MAX_APP_ENV_NAME_LENGTH, `Variable names hold at most ${MAX_APP_ENV_NAME_LENGTH} characters`)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Variable names hold letters, digits and underscores, and do not start with a digit");

const EnvValueSchema = z.string().refine(value => !value.includes("\0"), "Variable values cannot hold a NUL character");

export const RootDirectorySchema = z
  .string()
  .max(MAX_ROOT_DIRECTORY_LENGTH)
  .transform((value, context) => {
    const parsed = parseRootDirectory(value);

    if (parsed.ok) return parsed.rootDirectory;

    context.addIssue({ code: "custom", message: parsed.reason });

    return z.NEVER;
  })
  .openapi({
    description: "The folder of the repository to build, such as `apps/web` in a monorepo. Leave out, or send an empty string, to build the repository root.",
    example: "apps/web"
  });

const EnvSchema = z
  .record(EnvNameSchema, EnvValueSchema)
  .refine(env => Object.keys(env).length <= MAX_APP_ENV_VARIABLES, `An App holds at most ${MAX_APP_ENV_VARIABLES} variables`)
  .refine(env => Buffer.byteLength(JSON.stringify(env)) <= MAX_APP_ENV_BYTES, "The variables of an App hold at most 64 KB in total")
  .refine(env => !("PORT" in env), "PORT is set by Console from the port of the App");

const PresetSchema = z.object({ id: z.string(), label: z.string() });

const ReadinessFindingSchema = z.object({
  code: z.enum(READINESS_CODES),
  severity: z.enum(READINESS_SEVERITIES).openapi({
    description: "`error`: the build will fail. `warning`: the build may succeed but the App will likely not start or work as expected. `info`: worth knowing."
  }),
  message: z.string()
});

const ReadinessSchema = z.array(ReadinessFindingSchema).openapi({
  description: "What Console expects to go wrong, read from a few files of the repository without running anything. It never blocks an import."
});

export const InspectAppRepositoryRequestSchema = z.object({
  data: z.object({ repository: RepositorySchema, githubInstallationId: GithubInstallationIdSchema.optional(), rootDirectory: RootDirectorySchema.optional() })
});

export const InspectAppRepositoryResponseSchema = z.object({
  data: z.object({
    repository: z.string(),
    isPrivate: z.boolean(),
    defaultBranch: z.string(),
    branches: z.array(z.string()),
    preset: PresetSchema,
    readiness: ReadinessSchema,
    suggestedName: z.string()
  })
});

export const CreateAppRequestSchema = z.object({
  data: z.object({
    name: z.string().trim().min(1).max(MAX_APP_NAME_LENGTH),
    repository: RepositorySchema,
    githubInstallationId: GithubInstallationIdSchema.optional(),
    branch: BranchSchema.optional().openapi({ description: "The production branch. Defaults to the repository's default branch." }),
    rootDirectory: RootDirectorySchema.optional(),
    projectId: z.string().uuid().optional(),
    port: z
      .number()
      .int()
      .min(1)
      .max(65535)
      .optional()
      .default(8080)
      .openapi({ description: "The port the app listens on. Console passes it to the app as `PORT`, which `env` cannot set." }),
    cpu: z.number().min(0.1).max(64).optional().default(0.5),
    memory: z
      .string()
      .regex(/^\d+(Mi|Gi)$/)
      .optional()
      .default("512Mi"),
    storage: z
      .string()
      .regex(/^\d+(Mi|Gi)$/)
      .optional()
      .default("1Gi"),
    env: EnvSchema.optional().default({})
  })
});

export const AppBuildSchema = z.object({
  id: z.string().uuid(),
  trigger: z.enum(appBuildTriggerEnum.enumValues),
  status: z.enum(appBuildStatusEnum.enumValues),
  branch: z.string(),
  commitSha: z.string(),
  commitMessage: z.string().nullable(),
  commitAuthor: z.string().nullable(),
  hasImage: z
    .boolean()
    .openapi({ description: "True once the build pushed an image. Only a ready build that production is not running can be rolled back to." }),
  isProduction: z.boolean().openapi({ description: "True for the build Console last saw become ready in production." }),
  error: z.string().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  createdAt: z.string()
});

export const AppSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid().nullable(),
  name: z.string(),
  repository: z.string(),
  repositoryAccess: z.enum(["installation", "public", "disconnected"]).openapi({
    description:
      "`public` Apps are read without a GitHub installation and deploy only on request. `disconnected` Apps lost their installation and stopped deploying."
  }),
  productionBranch: z.string(),
  rootDirectory: z.string().nullable().openapi({ description: "The folder of the repository the App is built from. Null for the repository root." }),
  preset: z.string().nullable(),
  port: z.number(),
  cpu: z.number(),
  memory: z.string(),
  storage: z.string(),
  autoDeploy: z.boolean(),
  productionUrl: z.string().nullable(),
  productionDeploymentId: z.string().nullable().openapi({ description: "The dseq of the production deployment, once there is one." }),
  latestBuild: AppBuildSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string()
});

export const AppIdParamsSchema = z.object({ id: z.string().uuid() });
export const AppBuildParamsSchema = z.object({ id: z.string().uuid(), buildId: z.string().uuid() });

export const AppResponseSchema = z.object({ data: AppSchema });
export const CreateAppResponseSchema = z.object({ data: AppSchema.extend({ readiness: ReadinessSchema }) });
export const ListAppsResponseSchema = z.object({ data: z.array(AppSchema) });
export const AppBuildResponseSchema = z.object({ data: AppBuildSchema });
export const ListAppBuildsResponseSchema = z.object({ data: z.array(AppBuildSchema) });
export const AppBuildWithLogsResponseSchema = z.object({ data: AppBuildSchema.extend({ logs: z.string() }) });

export const AppBuildReportParamsSchema = z.object({ buildId: z.string().uuid() });
export const AppBuildLogsQuerySchema = z.object({ offset: z.coerce.number().int().min(0) });
export const AppBuildResultRequestSchema = z.object({
  status: z.enum(["succeeded", "failed"]),
  digest: z
    .string()
    .regex(/^sha256:[a-f0-9]{64}$/)
    .optional()
});

export type InspectAppRepositoryRequest = z.infer<typeof InspectAppRepositoryRequestSchema>;
export type InspectAppRepositoryResponse = z.infer<typeof InspectAppRepositoryResponseSchema>;
export type CreateAppRequest = z.infer<typeof CreateAppRequestSchema>;
export type AppBuildOutputSchema = z.infer<typeof AppBuildSchema>;
export type AppOutputSchema = z.infer<typeof AppSchema>;
export type AppResponse = z.infer<typeof AppResponseSchema>;
export type CreateAppResponse = z.infer<typeof CreateAppResponseSchema>;
export type ListAppsResponse = z.infer<typeof ListAppsResponseSchema>;
export type AppBuildResponse = z.infer<typeof AppBuildResponseSchema>;
export type ListAppBuildsResponse = z.infer<typeof ListAppBuildsResponseSchema>;
export type AppBuildWithLogsResponse = z.infer<typeof AppBuildWithLogsResponseSchema>;
