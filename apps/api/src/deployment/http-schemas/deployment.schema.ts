import type { SDLInput } from "@akashnetwork/chain-sdk";
import { DeploymentInfoSchema } from "@akashnetwork/http-sdk";
import { z } from "@hono/zod-openapi";

import { SignTxResponseOutputSchema } from "@src/billing/http-schemas/tx.schema";
import { isoDateTime } from "@src/core/lib/iso-date-time/iso-date-time";
import { GENERATED_SERVICE_NAME, MAX_MANIFEST_VERSION_LENGTH, MAX_SUBMITTED_SDL_LENGTH } from "@src/deployment/config/sdl.config";
import { MAX_DEPLOYMENT_NAME_LENGTH } from "@src/deployment/utils/deployment-name/deployment-name";
import { TemplateIdSchema } from "@src/template/http-schemas/template.schema";
import { openApiExampleAddress } from "@src/utils/constants";
import { AkashAddressSchema, DseqSchema } from "@src/utils/schema";
import { LeaseStatusResponseSchema } from "./lease.schema";
import { MAX_RUNTIME_LIMIT_INCREMENT_HOURS } from "./runtime-limit";

const DetectedGpuSchema = z.object({
  vendor: z.string().nullable().openapi({ description: "Canonical vendor key, e.g. `nvidia`. Null for a card the console's model catalog does not list." }),
  model: z.string().nullable().openapi({ description: "Canonical SDL model key, e.g. `h100`. Null for a card the console's model catalog does not list." }),
  displayName: z.string().openapi({ description: "Marketing-correct label, e.g. `H100`, falling back to what the driver reported for an unlisted card." }),
  memoryMb: z.number().int().openapi({ description: "Per-card memory as the driver reports it, in MiB." }),
  interface: z.string().nullable().openapi({ description: "`sxm` or `pcie` when the catalog names one, else null." }),
  count: z.number().int().positive().openapi({ description: "Identical cards folded into one entry." })
});

const DetectedLeaseGpusSchema = z
  .object({
    services: z.array(z.object({ service: z.string(), gpus: z.array(DetectedGpuSchema) })),
    driverVersion: z.string().nullable(),
    detectedAt: isoDateTime()
  })
  .openapi({
    description:
      "GPUs the console observed running inside this lease's containers, as distinct from the models its group requested. Absent until the console has looked, and for a lease it cannot look inside."
  });

const OfferedGpuSchema = z.object({
  vendor: z.string().openapi({ description: "Vendor key the provider offered, e.g. `nvidia`." }),
  model: z.string().openapi({ description: "SDL model key the provider offered, e.g. `a100`." }),
  displayName: z.string().openapi({ description: "Marketing-correct label for the model, e.g. `A100`." }),
  ram: z
    .string()
    .nullable()
    .openapi({ description: "Per-card memory, e.g. `80Gi`, when the offer names it. Providers name it only when the SDL asked for it." }),
  interface: z.string().nullable().openapi({ description: "`sxm` or `pcie` when the offer names it. Providers name it only when the SDL asked for it." }),
  count: z.number().int().positive().openapi({ description: "Cards of this model offered across every replica, identical ones folded into one entry." })
});

const OfferedLeaseGpusSchema = z
  .object({
    gpus: z.array(OfferedGpuSchema),
    recordedAt: isoDateTime()
  })
  .openapi({
    description:
      "GPUs the provider offered for this lease in the bid it was created from, which is what an `Any model` request resolves to. Absent until the console has recorded the bid, and for a lease whose deployment the console does not manage."
  });

const DeploymentLeaseSchema = z.object({
  id: z.object({
    owner: z.string(),
    dseq: DseqSchema,
    gseq: z.number(),
    oseq: z.number(),
    provider: z.string(),
    bseq: z.number()
  }),
  state: z.string(),
  price: z.object({
    denom: z.string(),
    amount: z.string()
  }),
  created_at: z.string(),
  closed_on: z.string(),
  reason: z.string().optional(),
  reclamation: z
    .object({
      window: z.string().optional(),
      started_at: z.string().optional(),
      deadline: z.string().optional(),
      reason: z.string().optional()
    })
    .optional()
    .openapi({
      description:
        "Present only on a lease its provider has flagged for reclamation. `deadline` is unix seconds; `reason` is a `lease_closed_reason_*` enum name."
    }),
  detectedGpus: DetectedLeaseGpusSchema.optional(),
  offeredGpus: OfferedLeaseGpusSchema.optional(),
  status: z.nullable(LeaseStatusResponseSchema)
});

export const DeploymentResponseSchema = z.object({
  deployment: z.object({
    id: z.object({
      owner: z.string(),
      dseq: DseqSchema
    }),
    state: z.string(),
    hash: z.string(),
    created_at: z.string()
  }),
  leases: z.array(DeploymentLeaseSchema),
  escrow_account: z.object({
    id: z.object({
      scope: z.string(),
      xid: z.string()
    }),
    state: z.object({
      owner: z.string(),
      state: z.string(),
      transferred: z.array(
        z.object({
          denom: z.string(),
          amount: z.string()
        })
      ),
      settled_at: z.string(),
      funds: z.array(
        z.object({
          denom: z.string(),
          amount: z.string()
        })
      ),
      deposits: z.array(
        z.object({
          owner: z.string(),
          height: z.string(),
          source: z.string(),
          balance: z.object({
            denom: z.string(),
            amount: z.string()
          })
        })
      )
    })
  })
});

/** A sibling of `consoleSettings` rather than a member of it, because that object is null unless both an sdl and a manifest version were recorded, which a deployment named on its own never has. */
const DeploymentNameResponseSchema = z.string().nullable().openapi({
  description: "The name this deployment carries, or null for one created before the console recorded names."
});

/** The fields a list shows, excluding both the ones that cost a chain read per row and `autoTopUpEnabled`, which no client can set and which every deployment a user made carries as true. */
const ListedDeploymentSettingsSchema = z.object({
  name: DeploymentNameResponseSchema,
  runtimeLimitHours: z.number().int().nullable().openapi({
    description: "Runtime limit in hours chosen at deployment creation, or null for always-on funding."
  }),
  runtimeEndsAt: isoDateTime().nullable().openapi({
    description: "When the runtime limit expires, or null for a limit no lease has anchored yet."
  }),
  closed: z.boolean().openapi({
    description: "The console's own bookkeeping, which can trail `deployment.state`. Trust `deployment.state` when the two disagree."
  })
});

const DeploymentLeaseListItemSchema = DeploymentResponseSchema.extend({
  leases: z.array(DeploymentLeaseSchema.omit({ status: true })),
  name: DeploymentNameResponseSchema,
  groups: DeploymentInfoSchema.shape.groups.meta({
    description: "The resource groups the deployment declares, as recorded for it rather than as its SDL spells them."
  }),
  settings: ListedDeploymentSettingsSchema.nullable().openapi({
    description: "What the console holds about this deployment, or null when it holds nothing."
  }),
  projectId: z.guid().nullable().optional().openapi({
    description: "Project the deployment is filed in, or null for one the console has not filed. Present only for requests in organization mode."
  })
});

const ConsoleSettingsSchema = z.object({
  sdl: z.string().openapi({
    description: "The SDL the console stored for this deployment. Re-serialized YAML, so not byte-identical to the submitted document."
  }),
  manifestVersion: z.string().openapi({
    description: "Base64 of the manifest version the console recorded for this deployment. Deliberately not a hash of the `sdl` above."
  }),
  definition: z.record(z.string(), z.unknown()).nullable().openapi({
    description:
      "The same stored SDL as a JSON object, in the shape `definition` takes on PUT /v1/deployments/{dseq}/definition, so it can be edited and sent back as it is. Secrets appear only as their `ac-secret://NAME` references. Null only if the stored SDL cannot be read as a document."
  }),
  templateId: z.string().nullable().openapi({
    description: "ID of the gallery template the deployment was created from, or null when it was not created from one."
  }),
  templateVersion: z
    .object({
      templateId: z.guid().openapi({ description: "ID of the console template, as GET /v1/user-templates/{id} takes it." }),
      title: z.string().openapi({ description: "The template's title as it reads now." }),
      version: z
        .number()
        .int()
        .positive()
        .openapi({ description: "Number of the version the deployment was created from, which may be older than the template's current one." })
    })
    .nullable()
    .openapi({
      description:
        "The console template version the deployment was created from, or null when it was not created from one, or from one the caller cannot read or that was since deleted or removed."
    })
});

export const GetDeploymentResponseSchema = z.object({
  data: DeploymentResponseSchema.extend({
    name: DeploymentNameResponseSchema,
    consoleSettings: ConsoleSettingsSchema.nullable().openapi({
      description: "What the console recorded for this deployment, or null when it recorded nothing."
    })
  })
});

/** POST /v1/leases answers with the deployment as the chain describes it, without the console's own record. */
export const CreateLeaseResponseSchema = z.object({
  data: DeploymentResponseSchema
});

export const GetDeploymentParamsSchema = z.object({
  dseq: DseqSchema.describe("Deployment sequence number")
});

/** Every reader treats an empty seal as no seal, so accepting one would take a request the caller meant as a secret write and silently do nothing. */
const SealedSecretsSchema = z.string().min(1);

/** Kubernetes' own env var name grammar, which the SDL accepts and a stored `NAME=value` entry can round-trip. */
const ENV_VARIABLE_NAME = /^[-._a-zA-Z][-._a-zA-Z0-9]*$/;

const SecretEnvSchema = z.array(z.string().regex(ENV_VARIABLE_NAME));

const RecordKeySchema = z.string();

const EnvVariableKeySchema = z.string().regex(ENV_VARIABLE_NAME);

/** zod skips a `__proto__` key before its key schema sees it and leaves it out of the parsed record, so a request naming one is refused rather than applied without it. */
function recordRefusingProto<V extends z.ZodType>(keySchema: z.ZodType<string, string>, valueSchema: V) {
  return z.preprocess(
    (input, context) => {
      if (typeof input === "object" && input !== null && Object.hasOwn(input, "__proto__")) {
        context.addIssue({ code: "custom", message: "__proto__ cannot be used as a name", path: ["__proto__"] });
      }
      return input;
    },
    z.record(keySchema, valueSchema)
  );
}

const MAX_TEMPLATE_ID_LENGTH = 255;

/** Trimmed before it is measured, so a name of nothing but spaces is refused rather than stored as a blank one. */
const DeploymentNameSchema = z.string().trim().min(1).max(MAX_DEPLOYMENT_NAME_LENGTH);

const SubmittedSdlSchema = z.string().max(MAX_SUBMITTED_SDL_LENGTH);

/** A record rather than an object schema, so the keys keep the order they were sent in and the compact JSON a seal is bound to is the one the caller serialized. */
const SdlDefinitionSchema = recordRefusingProto(RecordKeySchema, z.unknown())
  .refine(definition => JSON.stringify(definition).length <= MAX_SUBMITTED_SDL_LENGTH, {
    message: `The definition must not exceed ${MAX_SUBMITTED_SDL_LENGTH} characters once serialized as compact JSON`
  })
  .openapi({
    description:
      "The SDL as a JSON object, with the same fields an SDL document has (`version`, `services`, `profiles`, `deployment` and, where used, `endpoints`), as an alternative to the SDL text. Validated like the text, with each problem reported at its path. Reference a secret as `NAME=ac-secret://NAME` in an env entry. A `sealedSecrets` sent beside it is bound to the definition's compact JSON, `JSON.stringify(definition)` with its keys in the order sent.",
    example: {
      version: "2.0",
      services: {
        web: {
          image: "nginx:1.27.2",
          env: ["MODE=production", "API_KEY=ac-secret://API_KEY"],
          expose: [{ port: 80, as: 80, to: [{ global: true }] }]
        }
      },
      profiles: {
        compute: { web: { resources: { cpu: { units: 0.5 }, memory: { size: "512Mi" }, storage: [{ size: "1Gi" }] } } },
        placement: { dcloud: { pricing: { web: { denom: "uact", amount: 1000 } } } }
      },
      deployment: { web: { dcloud: { profile: "web", count: 1 } } }
    }
  });

/** Exactly one of the two spellings of a document, so a request carrying both is refused rather than one of them silently ignored. */
function namesOneDocument(data: { sdl?: string; definition?: Record<string, unknown> }): boolean {
  return (data.sdl === undefined) !== (data.definition === undefined);
}

const ONE_DOCUMENT = { message: "Send either sdl or definition, exactly one of them" };

const CreateDeploymentFieldsSchema = z.object({
  sdl: SubmittedSdlSchema,
  name: DeploymentNameSchema.optional().openapi({
    description:
      "Name for this deployment, shown wherever it is listed. Omit it and the console names the deployment after the services the SDL declares, joined with `+`."
  }),
  sealedSecrets: SealedSecretsSchema.optional().openapi({
    description:
      "Compact JWE sealing a flat name-to-value map of the secrets this SDL references, encrypted to the console's public sealing key. Fetch that key and the claims to sign from GET /v1/sdl-secrets-context. Values are never returned by any endpoint once sealed."
  }),
  secretEnv: SecretEnvSchema.optional().openapi({
    description:
      "Names of the environment variables whose values are secret, in every service the SDL declares. The console seals each named value, which no endpoint returns afterwards, and stores every other env value as submitted, so it stays readable. An empty list keeps every env value readable. Omit it and the console seals every env value, unless the request carries `sealedSecrets`. Registry credentials are sealed either way. Needs no client-side encryption.",
    example: ["API_KEY", "DATABASE_URL"]
  }),
  inheritSecretsFrom: DseqSchema.optional().openapi({
    description:
      "Dseq of a deployment you can change, under the same owner as this one, whose stored secrets this deployment starts from, for redeploying an SDL without re-entering its values. The source may be closed. A name also present in `sealedSecrets` takes precedence over the inherited one."
  }),
  runtimeLimitHours: z
    .number()
    .int()
    .min(1)
    .max(MAX_RUNTIME_LIMIT_INCREMENT_HOURS)
    .optional()
    .openapi({
      description: `Optional runtime limit in hours (1 to ${MAX_RUNTIME_LIMIT_INCREMENT_HOURS}), counted from lease start. Automatic funding keeps the deployment running until the limit, then the deployment is closed automatically and unused funds are returned. Extend a limit with PATCH /v2/deployment-settings/{dseq}. Omit for always-on funding.`
    }),
  projectId: z.guid().optional().openapi({
    description: "Project to file the deployment in."
  }),
  templateId: TemplateIdSchema.max(MAX_TEMPLATE_ID_LENGTH).optional().openapi({
    description:
      "ID of a gallery template, as listed by GET /v1/templates-list. Sent with `sdl` or `definition`, it names the template the document came from: the console links the deployment to that template's guide and does not check the ID against the gallery. Sent without either, the console deploys the template's own SDL, with `overrides` applied, and answers 404 for an ID the gallery does not list."
  }),
  templateVersionId: z.guid().optional().openapi({
    description:
      "ID of the template version the SDL came from. Readers of the template may name its current version and its editors any version. Cannot be combined with `templateId`."
  })
});

export const CreateDeploymentResponseSchema = z.object({
  data: z.object({
    dseq: DseqSchema,
    manifest: z.string(),
    signTx: SignTxResponseOutputSchema.shape.data
  })
});

export const CreateDeploymentQuerySchema = z.object({
  async: z
    .enum(["true", "false"])
    .optional()
    .transform(value => value === "true")
    .openapi({
      description:
        "With `true`, the deployment is created in the background: once every check that could refuse it has passed, the request answers 202 with the new deployment's `dseq` and an `activityId` to follow at `GET /v1/activities/{id}`."
    }),
  autoLease: z
    .enum(["true", "false"])
    .optional()
    .transform(value => value === "true")
    .openapi({
      description:
        "Console web only. With `true` beside `async=true`, Console also picks the first provider that bids and answers for every placement, and leases the deployment, in the background. The 202 then carries `autoLease: true`, and a `lease_create` activity reports the match and the lease. Ignored when unavailable."
    })
});

export const CreateDeploymentAcceptedResponseSchema = z.object({
  data: z.object({
    dseq: DseqSchema,
    manifest: z.string(),
    activityId: z.guid().openapi({ description: "The activity that reports how the create ends." }),
    autoLease: z.boolean().optional().openapi({ description: "True when Console also picks the provider and leases the deployment in the background." })
  })
});

export const CloseDeploymentParamsSchema = z.object({
  dseq: DseqSchema.describe("Deployment sequence number")
});

export const CloseDeploymentQuerySchema = z.object({
  async: z
    .enum(["true", "false"])
    .optional()
    .transform(value => value === "true")
    .openapi({
      description:
        "With `true`, the close finishes in the background: the request answers 202 with an `activityId` to follow at `GET /v1/activities/{id}` once every check that could refuse it has passed. It answers 200 as without it when there is nothing left to close, as when the deployment was already closed."
    }),
  batchId: z.guid().optional().openapi({
    description:
      "Groups this close with the other closes of one bulk close. The activity it records carries the id in `meta.batchId`, so a client can report the batch together. Any UUID the caller picks, sent with every close of the batch."
  })
});

export const CloseDeploymentResponseSchema = z.object({
  data: z.object({
    success: z.boolean()
  })
});

export const CloseDeploymentAcceptedResponseSchema = z.object({
  data: z.object({
    activityId: z.guid().openapi({ description: "The activity that reports how the close ends." })
  })
});

export const UpdateDeploymentRequestSchema = z.object({
  data: z.object({
    sdl: z.string().max(MAX_SUBMITTED_SDL_LENGTH),
    name: DeploymentNameSchema.optional().openapi({
      description:
        "Renames the deployment. Omitting it keeps the name the deployment already carries, unlike the rest of the definition this endpoint replaces wholesale."
    }),
    sealedSecrets: SealedSecretsSchema.optional().openapi({
      description:
        "Compact JWE sealing a flat name-to-value map of the secrets this SDL references, as on create. It replaces every value the deployment stored. Its presence also says which values are secret, as on create: an update carrying a seal stores its env values as submitted, while one carrying none seals every one of them."
    })
  })
});

type SdlExposeNode = NonNullable<SDLInput["services"][string]["expose"]>[number];
type SdlNextCase = NonNullable<NonNullable<SdlExposeNode["http_options"]>["next_cases"]>[number];

const PatchEnvSchema = recordRefusingProto(EnvVariableKeySchema, z.string().nullable()).openapi({
  description:
    "Merged into the service's env, keyed by environment variable name. A null value removes the variable. A patched variable is re-appended, so the order of the stored env list may change. Every written value is sealed unless the request says which are secret with `secretEnv`, or carries `sealedSecrets`."
});

/** Every one of these is a uint32 by the time it reaches the provider. */
const UINT32_MAX = 4294967295;

/** The SDL grammar's own ceiling, refused here so the message names the field rather than the whole document. */
const MAX_BODY_SIZE_BYTES = 104857600;

/** A zero body size is the sentinel the provider's hostname operator reads as "this workload predates http options", on which it drops the rest of the block for its own defaults. */
const MIN_BODY_SIZE_BYTES = 1;

/** Providers disagree on what a zero timeout means, nginx's own default under the Gateway API against none at all under ingress, so the ambiguous spelling is refused rather than resolved. */
const MIN_TIMEOUT_MS = 1;

const HTTP_NEXT_CASES = ["error", "timeout", "500", "502", "503", "504", "403", "404", "429", "off"] as const satisfies readonly SdlNextCase[];

/** `off` turns retrying off outright, so naming a case to retry on beside it is a contradiction. */
function retriesOffAlone(cases: readonly SdlNextCase[]): boolean {
  return cases.length === 1 || !cases.includes("off");
}

const PatchHttpOptionsSchema = z
  .object({
    maxBodySize: z.number().int().min(MIN_BODY_SIZE_BYTES).max(MAX_BODY_SIZE_BYTES),
    readTimeout: z.number().int().min(MIN_TIMEOUT_MS).max(UINT32_MAX),
    sendTimeout: z.number().int().min(MIN_TIMEOUT_MS).max(UINT32_MAX),
    nextTries: z.number().int().nonnegative().max(UINT32_MAX),
    nextTimeout: z.number().int().nonnegative().max(UINT32_MAX),
    nextCases: z
      .array(z.enum(HTTP_NEXT_CASES))
      .nonempty()
      .refine(retriesOffAlone, { message: '"off" cannot be combined with other cases' })
      .openapi({ description: 'Conditions the proxy retries on. Replaces the existing list; "off" disables retrying and stands alone.' })
  })
  .partial();

const MIN_PORT = 1;
const MAX_PORT = 65535;

const PortNumberSchema = z.number().int().min(MIN_PORT).max(MAX_PORT);

const PatchExposeSchema = z
  .object({
    port: PortNumberSchema.openapi({
      description:
        "Moves the container port the workload listens on. The entry is still addressed by the port it declares today. Refused onto a port the service already exposes, and on an endpoint reached through a leased IP."
    }),
    as: PortNumberSchema.openapi({
      description:
        "Moves the port the endpoint is reached on. Refused when it would change the endpoint's kind (a public TCP endpoint moving onto or off port 80), onto a port another endpoint of the service uses, and on an endpoint reached through a leased IP."
    }),
    accept: z.array(z.string()).openapi({
      description:
        "Custom domains. Replaces the existing list. Emptying it is rejected by providers that do not generate a hostname of their own, which leaves the patch recorded but undeployed."
    }),
    httpOptions: PatchHttpOptionsSchema
  })
  .partial();

/** Naming a field is not patching one: `{ expose: {} }` reaches the writer with nothing to write, so an empty record has to count for as little as an empty patch. */
function assignsAField(patch: Record<string, unknown>): boolean {
  return Object.values(patch).some(value => !isEmptyRecord(value));
}

export function assignsAnyServiceField(services: Record<string, Record<string, unknown>> | undefined): boolean {
  return Object.values(services ?? {}).some(assignsAField);
}

/** An array is a value even when empty, because `command: []` clears the list the service declared. */
function isEmptyRecord(value: unknown): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0;
}

export const PatchServiceSchema = z
  .object({
    image: z.string(),
    command: z.array(z.string()).nullable(),
    args: z.array(z.string()).nullable(),
    env: PatchEnvSchema,
    credentials: z
      .object({ host: z.string(), username: z.string(), password: z.string() })
      .nullable()
      .openapi({ description: "Private registry pull credentials. Null clears them." }),
    expose: recordRefusingProto(RecordKeySchema, PatchExposeSchema).openapi({
      description:
        "Keyed by the container port the stored SDL declares. Port numbers, hosts and http options are patchable; protocol, routing, endpoint kind and count are fixed at create. A random-port endpoint whose numbers change gets a new public port from the provider, and so can the service's other random-port endpoints when a container port move reorders them."
    }),
    storage: recordRefusingProto(RecordKeySchema, z.object({ mount: z.string(), readOnly: z.boolean() }).partial()).openapi({
      description: "Keyed by volume name. Mount point and read-only flag only — sizes are fixed at create."
    })
  })
  .partial();

const RESOURCE_SIZE = /^\d+(\.\d+)?(k|Ki|M|Mi|G|Gi|T|Ti)$/;

const BYTES_PER_SIZE_UNIT: Record<string, number> = {
  k: 1000,
  Ki: 1024,
  M: 1000 ** 2,
  Mi: 1024 ** 2,
  G: 1000 ** 3,
  Gi: 1024 ** 3,
  T: 1000 ** 4,
  Ti: 1024 ** 4
};

function bytesOf(size: string): number | undefined {
  const match = RESOURCE_SIZE.exec(size);

  return match ? parseFloat(size) * BYTES_PER_SIZE_UNIT[match[2]] : undefined;
}

/** Refused here because the SDL grammar reads a size with a unit it does not know as a count of bytes, and the chain only refuses an out-of-range one once the create transaction reaches it. */
function resourceSizeSchema(min: string, max: string) {
  const [minBytes, maxBytes] = [bytesOf(min)!, bytesOf(max)!];

  return z
    .string()
    .regex(RESOURCE_SIZE, "Must be a number followed by one of the units k, Ki, M, Mi, G, Gi, T or Ti")
    .refine(size => isBetween(bytesOf(size), minBytes, maxBytes), { message: `Must be from ${min} to ${max}` });
}

function isBetween(bytes: number | undefined, minBytes: number, maxBytes: number): boolean {
  return bytes === undefined || (bytes >= minBytes && bytes <= maxBytes);
}

/** The chain's per-replica bounds, which also keep the number out of the exponent notation the SDL grammar cannot read. */
const MIN_CPU_UNITS = 0.01;

const MAX_CPU_UNITS = 384;

const MAX_GPU_UNITS = 24;

const [MIN_MEMORY, MAX_MEMORY] = ["1Mi", "2Ti"];

const [MIN_STORAGE, MAX_STORAGE] = ["5Mi", "32Ti"];

const ServicePortSchema = z.object({
  port: PortNumberSchema.openapi({ description: "Container port the workload listens on." }),
  as: PortNumberSchema.optional().openapi({
    description:
      "Port the endpoint is reached on. Defaults to `port`. A port reached on 80 gets a hostname from the provider; any other port is reached on the provider's host through a port the provider picks."
  })
});

type ServicePort = z.infer<typeof ServicePortSchema>;

/** A later patch addresses an endpoint by its container port, and a provider builds one port per external port, so neither can repeat. */
function listsEachPortOnce(ports: ServicePort[]): boolean {
  const containerPorts = ports.map(({ port }) => port);
  const externalPorts = ports.map(({ port, as }) => as ?? port);

  return new Set(containerPorts).size === ports.length && new Set(externalPorts).size === ports.length;
}

export const CreateDeploymentServiceSchema = z.object({
  image: z.string().min(1).openapi({ description: "Container image, with its tag.", example: "nginx:1.27.2" }),
  resources: z.object({
    cpu: z
      .number()
      .min(MIN_CPU_UNITS)
      .max(MAX_CPU_UNITS)
      .openapi({ description: `CPU units, from ${MIN_CPU_UNITS} to ${MAX_CPU_UNITS}. 0.5 is half a core.`, example: 0.5 }),
    memory: resourceSizeSchema(MIN_MEMORY, MAX_MEMORY).openapi({
      description: `Memory, as a number and a unit, from ${MIN_MEMORY} to ${MAX_MEMORY}.`,
      example: "512Mi"
    }),
    storage: resourceSizeSchema(MIN_STORAGE, MAX_STORAGE).openapi({
      description: `Ephemeral disk, as a number and a unit, from ${MIN_STORAGE} to ${MAX_STORAGE}.`,
      example: "1Gi"
    }),
    gpu: z
      .object({
        units: z.number().int().min(1).max(MAX_GPU_UNITS).openapi({ description: "Number of GPUs." }),
        model: z.string().min(1).optional().openapi({ description: "NVIDIA model key, such as `rtx4090` or `h100`. Omit it to take any NVIDIA GPU." })
      })
      .optional()
  }),
  ports: z
    .array(ServicePortSchema)
    .min(1)
    .refine(listsEachPortOnce, { message: "Each port, and each port an endpoint is reached on, can be listed once" })
    .openapi({ description: "Ports to publish. Every one is reachable from the internet, and a deployment needs at least one." }),
  env: recordRefusingProto(EnvVariableKeySchema, z.string())
    .optional()
    .openapi({ description: "Environment variables, keyed by name. `secretEnv` says which values are secret, as it does for an SDL." })
});

type CreateDeploymentSource = {
  sdl?: string;
  definition?: object;
  service?: object;
  overrides?: object;
  templateId?: string;
  templateVersionId?: string;
};

/** One of `sdl`, `definition`, `service` and a `templateId` sent on its own says what to deploy, so a request naming two or none is refused rather than guessed at. */
function sourceRefusalOf(data: CreateDeploymentSource): string | undefined {
  const hasDocument = data.sdl !== undefined || data.definition !== undefined;

  if (data.definition !== undefined && (data.sdl !== undefined || data.service)) return "Send definition on its own, without sdl or service";
  if (data.service && data.sdl !== undefined) return "Send either sdl or service, not both";
  if (data.service && (data.templateId || data.templateVersionId)) return "service cannot be combined with templateId or templateVersionId";
  if (data.overrides && (hasDocument || !data.templateId)) return "overrides apply only to a deployment created from templateId without sdl or definition";
  if (!hasDocument && !data.service && !data.templateId) return "Send one of sdl, definition, service or templateId";

  return undefined;
}

export const CreateDeploymentRequestSchema = z.object({
  data: CreateDeploymentFieldsSchema.extend({
    sdl: SubmittedSdlSchema.optional().openapi({
      description:
        "SDL to deploy. Send exactly one of `sdl`, `definition` or `service`, or send none of them and a `templateId` to deploy that template. A `templateId` sent beside `sdl` or `definition` only names the template the document came from."
    }),
    definition: SdlDefinitionSchema.optional(),
    service: CreateDeploymentServiceSchema.optional().openapi({
      description: `Creates a deployment without an SDL: the console writes the SDL of one service named \`${GENERATED_SERVICE_NAME}\` from these inputs and stores it, so the deployment reads, patches and redeploys like any other. Address the service as \`${GENERATED_SERVICE_NAME}\` in PATCH /v1/deployments/{dseq}.`
    }),
    overrides: recordRefusingProto(RecordKeySchema, PatchServiceSchema).optional().openapi({
      description:
        "Changes to the SDL of the template named by `templateId`, keyed by service name, in the shape of `services` in PATCH /v1/deployments/{dseq}. Only for a deployment created from `templateId` without `sdl` or `definition`."
    })
  }).superRefine((data, context) => {
    const message = sourceRefusalOf(data);

    if (message) context.addIssue({ code: z.ZodIssueCode.custom, message });
  })
});

export const UpdateDeploymentResponseSchema = z.object({
  data: DeploymentResponseSchema
});

export const PatchDeploymentParamsSchema = z.object({
  dseq: DseqSchema.describe("Deployment sequence number")
});

/** A seal and a name are each a write no service patch can describe, so naming a service and changing none of its fields is how a caller asks for a rotation and nothing else. */
function patchesSomething(data: { services?: Record<string, Record<string, unknown>>; name?: string; sealedSecrets?: string }): boolean {
  return !!data.sealedSecrets || !!data.name || assignsAnyServiceField(data.services);
}

/** `.refine` rather than a length rule on the record itself, which this zod version does not offer. */
export const PatchDeploymentRequestSchema = z.object({
  data: z
    .object({
      services: recordRefusingProto(RecordKeySchema, PatchServiceSchema)
        .refine(services => Object.keys(services).length > 0, { message: "At least one service must be patched" })
        .optional()
        .openapi({
          description:
            "Keyed by service name. Only the named services are touched; omitted services keep their current definition. Omit it entirely to patch nothing about the definition, which is how a deployment is renamed on its own."
        }),
      name: DeploymentNameSchema.optional().openapi({
        description:
          "Renames the deployment. Supplied on its own it is the only patch that touches no definition, so it works on a deployment the console holds no SDL for and sends neither a deployment update nor a manifest."
      }),
      sealedSecrets: SealedSecretsSchema.optional().openapi({
        description:
          "Compact JWE sealing a flat name-to-value map, as on create, but holding only the names this patch replaces. Omitted names keep the values the deployment already stores. Its presence also says which values are secret, as on create: a patch carrying a seal stores the env values it writes as submitted, while one carrying none seals them, unless `secretEnv` says which are secret."
      }),
      secretEnv: SecretEnvSchema.optional().openapi({
        description:
          "Names of the environment variables this patch writes whose values are secret, in every service it patches. The console seals each named value, which no endpoint returns afterwards, and stores every other value the patch writes as submitted, so it stays readable. An empty list keeps every written value readable. Omit it and the console seals every value the patch writes, unless the patch carries `sealedSecrets`. Variables the patch does not write keep what they hold. Needs no client-side encryption.",
        example: ["API_KEY"]
      }),
      ifManifestVersion: z.string().min(1).max(MAX_MANIFEST_VERSION_LENGTH).optional().openapi({
        description:
          "Base64 manifest version this patch expects to be current. Rejected with 409 if the deployment has moved on, unless it moved on to the version this very patch produces, which makes a retry of it succeed. Omitting this does not turn the guard off: the patch is then guarded on the version it read for itself, so a concurrent patch still answers 409 rather than overwriting it."
      })
    })
    .refine(patchesSomething, { message: "At least one field must be patched, or sealed secrets supplied" })
});

export const PatchDeploymentResponseSchema = z.object({
  data: DeploymentResponseSchema.extend({
    name: DeploymentNameResponseSchema,
    manifestVersion: z.string().optional().openapi({
      description: "Base64 manifest version this patch recorded, which the deployment is now on. Absent for a rename, which records none."
    })
  })
});

export const PatchDeploymentQuerySchema = z.object({
  async: z
    .enum(["true", "false"])
    .optional()
    .transform(value => value === "true")
    .openapi({
      description:
        "With `true`, the patch is saved during the request and applied in the background: once it is saved, the request answers 202 with an `activityId` to follow at `GET /v1/activities/{id}` and the `manifestVersion` it saved. Every refusal and conflict still answers on the request and saves nothing. It answers 200 as without it for a rename alone, which has nothing to apply."
    })
});

export const PatchDeploymentAcceptedResponseSchema = z.object({
  data: z.object({
    activityId: z.guid().openapi({ description: "The activity that reports how applying the patch ends." }),
    manifestVersion: z.string().openapi({
      description:
        "Base64 manifest version this patch saved. Pass it as `ifManifestVersion` to patch again while this one is still being applied. The patches of one deployment are applied one at a time, so the newest one saved lands last."
    })
  })
});

export const ReplaceDeploymentDefinitionParamsSchema = z.object({
  dseq: DseqSchema.describe("Deployment sequence number")
});

export const ReplaceDeploymentDefinitionRequestSchema = z.object({
  data: z
    .object({
      sdl: SubmittedSdlSchema.optional().openapi({
        description:
          "The whole SDL the deployment should run from now on, as GET /v1/deployments/{dseq} returns it in `consoleSettings.sdl` or edited. Send it or `definition`, not both. Reference a secret as `NAME=ac-secret://NAME` in an env entry, or as `ac-secret://NAME` in a registry credential: a reference the request supplies no value for keeps the value the deployment stores, and a stored value no reference names any longer is dropped.",
        example:
          'version: "2.0"\nservices:\n  web:\n    image: nginx:1.27.2\n    env:\n      - MODE=production\n      - API_KEY=ac-secret://API_KEY\n    expose:\n      - port: 80\n        to:\n          - global: true\n'
      }),
      name: DeploymentNameSchema.optional().openapi({
        description: "Renames the deployment. Omitting it keeps the name the deployment already carries."
      }),
      sealedSecrets: SealedSecretsSchema.optional().openapi({
        description:
          "Compact JWE sealing a flat name-to-value map, bound to the SDL in this request, holding only the secrets this request sets. Omitted names keep the values the deployment stores. Its presence also says no env value it does not name is secret, as on create."
      }),
      secretEnv: SecretEnvSchema.optional().openapi({
        description:
          "Names of the environment variables whose values are secret, in every service the SDL declares. The console seals each named value, which no endpoint returns afterwards, and stores every other value the request adds or changes as submitted. An empty list keeps every added or changed value readable. Omit it and the console seals every value the request adds or changes, unless the request carries `sealedSecrets`. A value left as the deployment stores it keeps what it holds either way. Needs no client-side encryption.",
        example: ["API_KEY"]
      }),
      ifManifestVersion: z.string().min(1).max(MAX_MANIFEST_VERSION_LENGTH).optional().openapi({
        description:
          "Base64 manifest version this request expects to be current, as GET /v1/deployments/{dseq} returns it in `consoleSettings.manifestVersion`. Rejected with 409 if the deployment has moved on, unless it moved on to the version this very request produces, which makes a retry of it succeed. Omitting it still guards on the version the request read, as for a patch."
      }),
      definition: SdlDefinitionSchema.optional()
    })
    .refine(namesOneDocument, ONE_DOCUMENT)
});

export const ReplaceDeploymentDefinitionQuerySchema = z.object({
  async: z
    .enum(["true", "false"])
    .optional()
    .transform(value => value === "true")
    .openapi({
      description:
        "With `true`, the definition is saved during the request and applied in the background: once it is saved, the request answers 202 with an `activityId` to follow at `GET /v1/activities/{id}` and the `manifestVersion` it saved. Every refusal and conflict still answers on the request and saves nothing."
    })
});

export const ReplaceDeploymentDefinitionResponseSchema = z.object({
  data: DeploymentResponseSchema.extend({
    name: DeploymentNameResponseSchema,
    manifestVersion: z.string().openapi({ description: "Base64 manifest version this request recorded, which the deployment is now on." })
  })
});

export const ReplaceDeploymentDefinitionAcceptedResponseSchema = z.object({
  data: z.object({
    activityId: z.guid().openapi({ description: "The activity that reports how applying the definition ends." }),
    manifestVersion: z.string().openapi({
      description:
        "Base64 manifest version this request saved. Pass it as `ifManifestVersion` to change the deployment again while this one is still being applied."
    })
  })
});

const DefinitionCheckDocumentSchema = z.object({
  sdl: SubmittedSdlSchema.optional().openapi({ description: "The SDL to check. Send it or `definition`, not both." }),
  definition: SdlDefinitionSchema.optional(),
  sealedSecrets: SealedSecretsSchema.optional().openapi({
    description: "A seal the deploying request would carry, checked as that request would check it. Opened to see which names it supplies, and never stored."
  }),
  secretEnv: SecretEnvSchema.optional().openapi({ description: "The `secretEnv` the deploying request would carry." })
});

export const ValidateDeploymentRequestSchema = z.object({
  data: DefinitionCheckDocumentSchema.extend({
    inheritSecretsFrom: DseqSchema.optional().openapi({
      description: "The `inheritSecretsFrom` the create would carry, whose stored values answer the references they name."
    })
  }).refine(namesOneDocument, ONE_DOCUMENT)
});

export const ValidateDeploymentDefinitionParamsSchema = z.object({
  dseq: DseqSchema.describe("Deployment sequence number")
});

export const ValidateDeploymentDefinitionRequestSchema = z.object({
  data: DefinitionCheckDocumentSchema.refine(namesOneDocument, ONE_DOCUMENT)
});

export const ValidateDeploymentResponseSchema = z.object({
  data: z.object({
    valid: z
      .boolean()
      .openapi({ description: "True when the check found no error, so the same request would not be refused for its document or its secrets." }),
    errors: z
      .array(
        z.object({
          path: z
            .string()
            .openapi({ description: "JSON pointer into the document, such as `/services/web/env/1`. Empty when the error concerns the document as a whole." }),
          keyword: z.string().openapi({ description: "What kind of check failed, such as `required`, `sdl-reference` or `deployment_resources_changed`." }),
          message: z.string()
        })
      )
      .openapi({ description: "Every error found, not only the first. Each one would make the same request fail." }),
    keptSecrets: z.array(z.string()).openapi({
      description:
        "Names of the secret references whose value would come from what the console already stores (the deployment's own secrets, or those of `inheritSecretsFrom`) rather than from this request."
    })
  })
});

export const CreateDeploymentDefinitionParamsSchema = z.object({
  dseq: DseqSchema.describe("Deployment sequence number")
});

export const CreateDeploymentDefinitionRequestSchema = z.object({
  data: CreateDeploymentFieldsSchema.pick({ sealedSecrets: true })
    .extend({
      sdl: SubmittedSdlSchema.optional().openapi({ description: "SDL the deployment runs. Send it or `definition`, not both." }),
      definition: SdlDefinitionSchema.optional()
    })
    .refine(namesOneDocument, ONE_DOCUMENT)
});

export const CreateDeploymentDefinitionResponseSchema = z.object({
  data: ConsoleSettingsSchema.omit({ templateId: true, templateVersion: true, definition: true })
});

export const deploymentListMaxLimit = 100;

export const DeploymentListStateSchema = z.enum(["active", "closed"]);
export type DeploymentListState = z.infer<typeof DeploymentListStateSchema>;

export const ListDeploymentsQuerySchema = z.object({
  state: DeploymentListStateSchema.default("active").openapi({
    description: "Which of the owner's deployments to list. `closed` serves the archive."
  }),
  reverse: z
    .enum(["true", "false"])
    .default("false")
    .transform(value => value === "true")
    .openapi({
      description: "Newest deployment first when true, rather than the default oldest-first order."
    }),
  search: z
    .string()
    .trim()
    .max(MAX_DEPLOYMENT_NAME_LENGTH)
    .optional()
    .transform(value => value || undefined)
    .openapi({
      description:
        "Case-insensitive substring matched against each deployment's console name and its dseq. It spans every deployment in `state` before paging, so `total` and `hasMore` describe the matches rather than the state. A search of `active` deployments is refused past a cap on how many it spans; a search of the archive (`closed`) has no cap while the console's index answers."
    }),
  skip: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0).openapi({
    description: "Deployments to skip before the page begins."
  }),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(deploymentListMaxLimit)
    .default(deploymentListMaxLimit)
    .openapi({
      description: `Deployments per page, at most ${deploymentListMaxLimit}. Omitting it pages from the start rather than returning every deployment, so page on while \`hasMore\` is true.`
    }),
  projectId: z.guid().optional().openapi({
    description:
      "Lists only the deployments filed in this project. A project the caller cannot reach lists nothing, like one that does not exist. Ignored outside organization mode."
  })
});

export type ListDeploymentsQuery = z.infer<typeof ListDeploymentsQuerySchema>;

export const ListDeploymentsResponseSchema = z.object({
  data: z.object({
    deployments: z.array(DeploymentLeaseListItemSchema),
    pagination: z.object({
      total: z.number().nullable().openapi({
        description:
          "Deployments the owner holds in this state, counted from the console's own index. The archive (`closed`) is listed from that same index, so its count always agrees with its pages; `active` deployments are listed live, so their count can briefly lag behind the list. Null when the index cannot answer, which leaves the count unknown rather than understated; page on `hasMore` regardless."
      }),
      skip: z.number(),
      limit: z.number(),
      hasMore: z.boolean().openapi({ description: "Whether a further page exists." })
    })
  })
});

/** One page of any list that shows names is at most this long, so a lookup never asks for more than a screen shows. */
export const MAX_DEPLOYMENT_NAMES_PER_REQUEST = 100;

/** The answer is keyed by what was asked, so only the canonical spelling is accepted: a leading zero would come back under a key the caller never sent. */
const CanonicalDseqSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .openapi({ pattern: "^[1-9]\\d*$" });

/** Hono hands a query key given once as a string and a repeated one as an array, and both spell one lookup. */
const RepeatedDseqSchema = z.preprocess(
  value => (Array.isArray(value) ? value : [value]),
  z.array(CanonicalDseqSchema).min(1).max(MAX_DEPLOYMENT_NAMES_PER_REQUEST)
);

export const GetDeploymentNamesQuerySchema = z.object({
  dseq: RepeatedDseqSchema.openapi({
    description: `Deployment sequence numbers to resolve names for, repeated once per deployment, at most ${MAX_DEPLOYMENT_NAMES_PER_REQUEST} per request. Written without leading zeros, as the other deployment endpoints return them.`
  })
});

export const GetDeploymentNamesResponseSchema = z.object({
  data: z.record(z.string(), DeploymentNameResponseSchema).openapi({
    description: "Keyed by the dseqs asked about. Null for a deployment the console holds no name for, whether it recorded nothing or recorded it unnamed."
  })
});

export const ListWithResourcesParamsSchema = z.object({
  address: AkashAddressSchema.openapi({
    description: "Wallet Address",
    example: openApiExampleAddress
  }),
  skip: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).openapi({
    description: "Deployments to skip",
    example: 10
  }),
  limit: z.coerce.number().int().min(1).max(deploymentListMaxLimit).openapi({
    description: "Deployments to return",
    example: 10
  })
});

export const ListWithResourcesQuerySchema = z.object({
  status: z.enum(["active", "closed"]).openapi({
    description: "Filter by status",
    example: "closed"
  }),
  reverseSorting: z
    .string()
    .optional()
    .transform(val => val === "true")
    .openapi({
      description: "Reverse sorting",
      example: "true"
    })
});

export const ListWithResourcesResponseSchema = z.object({
  count: z.number(),
  results: z.array(
    z.object({
      owner: z.string(),
      dseq: DseqSchema,
      status: z.string(),
      createdHeight: z.number(),
      cpuUnits: z.number(),
      gpuUnits: z.number(),
      memoryQuantity: z.number(),
      storageQuantity: z.number(),
      leases: z.array(
        z.object({
          id: z.string(),
          owner: z.string(),
          provider: z
            .object({
              address: z.string(),
              hostUri: z.string()
            })
            .optional(),
          dseq: DseqSchema,
          gseq: z.number(),
          oseq: z.number(),
          state: z.string(),
          price: z.object({ denom: z.string(), amount: z.string() })
        })
      )
    })
  )
});

export const GetDeploymentByOwnerDseqParamsSchema = z.object({
  owner: AkashAddressSchema.openapi({
    description: "Owner's Address",
    example: openApiExampleAddress
  }),
  dseq: DseqSchema.openapi({ description: "Deployment sequence number" })
});

export const GetDeploymentByOwnerDseqResponseSchema = z.object({
  owner: z.string(),
  dseq: DseqSchema,
  balance: z.number(),
  denom: z.string(),
  status: z.string(),
  totalMonthlyCostUDenom: z.number(),
  leases: z.array(
    z.object({
      gseq: z.number(),
      oseq: z.number(),
      provider: z
        .object({
          address: z.string(),
          hostUri: z.string(),
          isDeleted: z.boolean(),
          attributes: z.array(
            z.object({
              key: z.string(),
              value: z.string()
            })
          )
        })
        .nullable(),
      status: z.string(),
      monthlyCostUDenom: z.number(),
      cpuUnits: z.number(),
      gpuUnits: z.number(),
      memoryQuantity: z.number(),
      storageQuantity: z.number()
    })
  ),
  events: z.array(
    z.object({
      txHash: z.string(),
      date: z.date(),
      type: z.string()
    })
  ),
  other: DeploymentInfoSchema
});

export const GetWeeklyDeploymentCostResponseSchema = z.object({
  data: z.object({
    weeklyCost: z.number().describe("Total weekly cost in USD of the deployments with auto top-up enabled whose spend the caller may read")
  })
});

const DeploymentSpendRateSchema = z.object({
  dseq: z.string(),
  price: z.object({ denom: z.string(), amount: z.string() }).openapi({
    description: "Summed price per block of the deployment's live leases in that denom, written as a lease writes its own price."
  })
});

export const GetSpendRateResponseSchema = z.object({
  data: z.object({
    deployments: z.array(DeploymentSpendRateSchema).openapi({
      description: "One entry per denom for each deployment holding at least one live lease. A deployment with no live lease is absent."
    })
  })
});

export type DeploymentResponse = z.infer<typeof DeploymentResponseSchema>;
export type CreateLeaseResponse = z.infer<typeof CreateLeaseResponseSchema>;
export type ConsoleSettings = z.infer<typeof ConsoleSettingsSchema>;
export type GetDeploymentResponse = z.infer<typeof GetDeploymentResponseSchema>;
export type CreateDeploymentRequest = z.infer<typeof CreateDeploymentRequestSchema>;
export type CreateDeploymentService = z.infer<typeof CreateDeploymentServiceSchema>;
/** A create once its source has been turned into the SDL it deploys, which is the only form the rest of a create knows. */
export type CreateDeploymentInput = Omit<CreateDeploymentRequest["data"], "sdl" | "definition" | "service" | "overrides"> & { sdl: string };
export type CreateDeploymentResponse = z.infer<typeof CreateDeploymentResponseSchema>;
export type CreateDeploymentQuery = z.infer<typeof CreateDeploymentQuerySchema>;
export type CreateDeploymentAcceptedResponse = z.infer<typeof CreateDeploymentAcceptedResponseSchema>;
export type CloseDeploymentResponse = z.infer<typeof CloseDeploymentResponseSchema>;
export type CloseDeploymentAcceptedResponse = z.infer<typeof CloseDeploymentAcceptedResponseSchema>;
export type CloseDeploymentQuery = z.infer<typeof CloseDeploymentQuerySchema>;
export type UpdateDeploymentRequest = z.infer<typeof UpdateDeploymentRequestSchema>;
export type PatchService = z.infer<typeof PatchServiceSchema>;
export type PatchDeploymentRequest = z.infer<typeof PatchDeploymentRequestSchema>;
export type PatchDeploymentResponse = z.infer<typeof PatchDeploymentResponseSchema>;
export type PatchDeploymentQuery = z.infer<typeof PatchDeploymentQuerySchema>;
export type PatchDeploymentAcceptedResponse = z.infer<typeof PatchDeploymentAcceptedResponseSchema>;
export type ReplaceDeploymentDefinitionRequest = z.infer<typeof ReplaceDeploymentDefinitionRequestSchema>;
/** A replacement once its document is spelled as SDL text, which is the only form the writer knows. */
export type ReplaceDeploymentDefinitionInput = Omit<ReplaceDeploymentDefinitionRequest["data"], "sdl" | "definition"> & { sdl: string };
export type ReplaceDeploymentDefinitionQuery = z.infer<typeof ReplaceDeploymentDefinitionQuerySchema>;
export type ReplaceDeploymentDefinitionResponse = z.infer<typeof ReplaceDeploymentDefinitionResponseSchema>;
export type ReplaceDeploymentDefinitionAcceptedResponse = z.infer<typeof ReplaceDeploymentDefinitionAcceptedResponseSchema>;
export type ValidateDeploymentRequest = z.infer<typeof ValidateDeploymentRequestSchema>;
export type ValidateDeploymentDefinitionRequest = z.infer<typeof ValidateDeploymentDefinitionRequestSchema>;
export type ValidateDeploymentResponse = z.infer<typeof ValidateDeploymentResponseSchema>;
export type CreateDeploymentDefinitionRequest = z.infer<typeof CreateDeploymentDefinitionRequestSchema>;
export type CreateDeploymentDefinitionInput = Omit<CreateDeploymentDefinitionRequest["data"], "sdl" | "definition"> & { sdl: string };
export type CreateDeploymentDefinitionResponse = z.infer<typeof CreateDeploymentDefinitionResponseSchema>;
export type UpdateDeploymentResponse = z.infer<typeof UpdateDeploymentResponseSchema>;
export type ListWithResourcesParams = z.infer<typeof ListWithResourcesParamsSchema>;
export type ListWithResourcesQuery = z.infer<typeof ListWithResourcesQuerySchema>;
export type ListWithResourcesResponse = z.infer<typeof ListWithResourcesResponseSchema>;
export type ListDeploymentsItem = z.infer<typeof DeploymentLeaseListItemSchema>;
export type GetDeploymentNamesResponse = z.infer<typeof GetDeploymentNamesResponseSchema>;
export type GetDeploymentByOwnerDseqResponse = z.infer<typeof GetDeploymentByOwnerDseqResponseSchema>;
export type GetWeeklyDeploymentCostResponse = z.infer<typeof GetWeeklyDeploymentCostResponseSchema>;
export type GetSpendRateResponse = z.infer<typeof GetSpendRateResponseSchema>;
export type DeploymentSpendRate = z.infer<typeof DeploymentSpendRateSchema>;
