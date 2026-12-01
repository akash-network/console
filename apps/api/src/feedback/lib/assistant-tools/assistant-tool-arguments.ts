import { z } from "@hono/zod-openapi";

import { MAX_RUNTIME_LIMIT_INCREMENT_HOURS } from "@src/deployment/http-schemas/runtime-limit";
import { deploymentCloseReasonEnum, MAX_CLOSE_REASON_DETAILS_LENGTH } from "@src/deployment/model-schemas";
import { MAX_DEPLOYMENT_NAME_LENGTH } from "@src/deployment/utils/deployment-name/deployment-name";
import {
  ASSISTANT_HARDWARE_INTERCONNECTS,
  AssistantDseqSchema,
  AssistantServicePatchSchema,
  ConfigurePlacementEditSchema,
  ConfigureServiceEditSchema
} from "@src/feedback/http-schemas/assistant-action.schema";
import { ASSISTANT_LIVE_HELP_REASONS } from "@src/feedback/http-schemas/assistant-conversation.schema";
import { TemplateIdSchema } from "@src/template/http-schemas/template.schema";
import { AkashAddressSchema } from "@src/utils/schema";

export const MAX_LOG_TAIL_LINES = 200;
export const MAX_GENERATED_SDL_LENGTH = 20_000;

const MAX_TEXT_LENGTH = 300;
const MAX_NAME_LENGTH = 100;
const MAX_TEMPLATE_ID_LENGTH = 255;
const MAX_API_PATH_LENGTH = 300;
const MAX_QUERY_PARAMETERS = 10;
export const MAX_FEATURE_REQUEST_LENGTH = 500;

const Dseq = AssistantDseqSchema.openapi({ description: "Deployment sequence number" });
const ServiceName = z.string().min(1).max(MAX_NAME_LENGTH).openapi({ description: "A service name the deployment's SDL declares" });
const ShortText = z.string().trim().min(1).max(MAX_TEXT_LENGTH);
const EnvName = z
  .string()
  .regex(/^[-._a-zA-Z][-._a-zA-Z0-9]*$/)
  .max(MAX_NAME_LENGTH);

const TemplateId = TemplateIdSchema.max(MAX_TEMPLATE_ID_LENGTH).openapi({ description: "An id list_templates returned" });
const GeneratedSdl = z.string().max(MAX_GENERATED_SDL_LENGTH).openapi({ description: "Used instead of templateId when both are given" });

function givesTemplateOrSdl({ templateId, sdl }: { templateId?: string; sdl?: string }): boolean {
  return !!templateId || !!sdl;
}

const TEMPLATE_OR_SDL = { message: "Give a templateId or an sdl" };

export const READ_TOOL_ARGUMENTS = {
  list_deployments: z.object({
    state: z.enum(["active", "closed"]).optional().openapi({ description: "Defaults to active" }),
    search: z
      .string()
      .trim()
      .max(MAX_DEPLOYMENT_NAME_LENGTH)
      .optional()
      .transform(value => value || undefined)
      .openapi({ description: "Part of a deployment name or dseq" })
  }),
  get_deployment: z.object({ dseq: Dseq }),
  get_bids: z.object({ dseq: Dseq }),
  get_balance_and_spend: z.object({}),
  get_lease_close_reason: z.object({ dseq: Dseq }),
  list_templates: z.object({
    query: z.string().max(MAX_TEXT_LENGTH).optional().openapi({ description: "Words to match, such as a model or app name" }),
    includeCommunity: z.boolean().optional().openapi({
      description:
        "Also lists community templates, which Akash has not reviewed. Set it only when the user asks for community templates or no other template fits."
    })
  }),
  search_docs: z.object({ query: ShortText }),
  check_availability: z.object({ templateId: TemplateId.optional(), sdl: GeneratedSdl.optional() }).refine(givesTemplateOrSdl, TEMPLATE_OR_SDL),
  read_console_api: z.object({
    path: z
      .string()
      .trim()
      .regex(/^\/[^\s?#]*$/, "Start the path with / and leave out the query")
      .max(MAX_API_PATH_LENGTH)
      .openapi({ description: "A catalog path with every {parameter} filled in, such as /v1/projects" }),
    query: z
      .record(z.string().max(MAX_NAME_LENGTH), z.union([z.string().max(MAX_TEXT_LENGTH), z.number(), z.boolean()]))
      .refine(query => Object.keys(query).length <= MAX_QUERY_PARAMETERS, { message: `Pass at most ${MAX_QUERY_PARAMETERS} query parameters` })
      .optional()
      .openapi({ description: "Query parameters the catalog lists after ? for that path" })
  })
};

export const CLIENT_TOOL_ARGUMENTS = {
  read_logs: z.object({
    dseq: Dseq,
    service: ServiceName.optional(),
    tailLines: z.number().int().min(1).max(MAX_LOG_TAIL_LINES).default(100)
  }),
  read_events: z.object({ dseq: Dseq }),
  read_configure_form: z.object({})
};

export const CONFIGURE_FORM_TOOL_NAMES = ["read_configure_form", "propose_edit_configure_form"] as const;

function changesSomething({ services, placements }: { services?: Record<string, object>; placements?: Record<string, object> }): boolean {
  const edits = [...Object.values(services ?? {}), ...Object.values(placements ?? {})];
  return edits.length > 0 && edits.every(changes => Object.keys(changes).length > 0);
}

const ResourceChangeSchema = z
  .object({
    cpu: z.number().positive().max(512).optional().openapi({ description: "vCPU units" }),
    memory: z
      .string()
      .regex(/^\d+(\.\d+)?(Ki|Mi|Gi|Ti|K|M|G|T)$/)
      .optional()
      .openapi({ description: "Such as 4Gi" }),
    storage: z
      .string()
      .regex(/^\d+(\.\d+)?(Ki|Mi|Gi|Ti|K|M|G|T)$/)
      .optional()
      .openapi({ description: "Ephemeral storage size, such as 10Gi" }),
    gpu: z
      .object({
        units: z.number().int().min(0).max(64),
        models: z.array(z.string().max(MAX_NAME_LENGTH)).max(10).optional().openapi({ description: "vendor/model pairs such as nvidia/a100" })
      })
      .optional(),
    count: z.number().int().min(1).max(100).optional().openapi({ description: "Replicas" })
  })
  .strict();

export const PROPOSAL_TOOL_ARGUMENTS = {
  create_deployment: z
    .object({
      templateId: TemplateId.optional(),
      sdl: GeneratedSdl.optional(),
      name: z.string().trim().min(1).max(MAX_DEPLOYMENT_NAME_LENGTH).optional(),
      runtimeLimitHours: z.number().int().min(1).max(MAX_RUNTIME_LIMIT_INCREMENT_HOURS).optional()
    })
    .refine(givesTemplateOrSdl, TEMPLATE_OR_SDL),
  choose_bid: z.object({
    dseq: Dseq,
    choices: z
      .array(
        z.object({
          gseq: z.number().int().positive(),
          oseq: z.number().int().positive(),
          provider: z.string().max(MAX_NAME_LENGTH).openapi({ description: "The bid's providerAddress" })
        })
      )
      .min(1)
      .max(10)
  }),
  update_deployment: z.object({
    dseq: Dseq,
    services: z.record(ServiceName, AssistantServicePatchSchema).refine(services => Object.keys(services).length > 0, { message: "Name at least one service" })
  }),
  set_secret: z.object({ dseq: Dseq, service: ServiceName, name: EnvName }),
  set_registry_credentials: z.object({
    dseq: Dseq,
    service: ServiceName,
    host: z.string().min(1).max(MAX_NAME_LENGTH).openapi({ description: "Registry host, such as ghcr.io" }),
    usernameHint: z.string().max(MAX_NAME_LENGTH).optional()
  }),
  redeploy_with_resources: z.object({
    dseq: Dseq,
    reason: ShortText,
    services: z.record(ServiceName, ResourceChangeSchema).refine(services => Object.keys(services).length > 0, { message: "Name at least one service" })
  }),
  rename_deployment: z.object({ dseq: Dseq, name: z.string().trim().min(1).max(MAX_DEPLOYMENT_NAME_LENGTH) }),
  move_deployment: z.object({ dseq: Dseq, projectId: z.string().uuid() }),
  add_runtime_hours: z.object({ dseq: Dseq, hours: z.number().int().min(1).max(MAX_RUNTIME_LIMIT_INCREMENT_HOURS) }),
  remove_runtime_limit: z.object({ dseq: Dseq }),
  send_manifest_again: z.object({ dseq: Dseq }),
  close_deployment: z.object({
    dseq: Dseq,
    reason: z.enum(deploymentCloseReasonEnum.enumValues),
    reasonDetails: z.string().trim().max(MAX_CLOSE_REASON_DETAILS_LENGTH).optional()
  }),
  create_alert: z.object({ dseq: Dseq }),
  redeem_coupon: z.object({ code: z.string().trim().min(1).max(MAX_NAME_LENGTH).optional() }),
  save_as_template: z.object({ dseq: Dseq, title: z.string().trim().min(1).max(MAX_NAME_LENGTH), description: ShortText.optional() }),
  favorite_provider: z.object({ provider: AkashAddressSchema.openapi({ description: "A providerAddress a read returned" }) }),
  request_hardware: z.object({
    gpuModel: z.string().trim().min(1).max(MAX_NAME_LENGTH),
    gpuCount: z.number().int().min(1).max(1000),
    interconnect: z.enum(ASSISTANT_HARDWARE_INTERCONNECTS).default("none"),
    notes: ShortText.optional()
  }),
  request_feature: z.object({
    request: z.string().trim().min(1).max(MAX_FEATURE_REQUEST_LENGTH).openapi({
      description:
        "One or two sentences, written for the Akash team, on what Console or Sidekick should be able to do and what it would let the user do, such as: Console should let me schedule a deployment to stop at night so I only pay for the hours I use."
    })
  }),
  buy_credits: z.object({ amountUsd: z.number().positive().max(100_000).optional() }),
  configure_auto_recharge: z.object({ thresholdUsd: z.number().positive().max(100_000).optional(), amountUsd: z.number().positive().max(100_000).optional() }),
  open_in_editor: z.object({
    dseq: Dseq.optional(),
    templateId: TemplateIdSchema.max(MAX_TEMPLATE_ID_LENGTH).optional(),
    sdl: z.string().max(MAX_GENERATED_SDL_LENGTH).optional()
  }),
  edit_configure_form: z
    .object({
      reason: ShortText.openapi({ description: "Why this edit, such as how many providers check_availability found with it" }),
      services: z.record(ServiceName, ConfigureServiceEditSchema).optional(),
      placements: z
        .record(z.string().min(1).max(MAX_NAME_LENGTH).openapi({ description: "A placement name read_configure_form returned" }), ConfigurePlacementEditSchema)
        .optional()
    })
    .refine(changesSomething, { message: "Change at least one field of each service or placement you name" })
};

export const LIVE_HELP_TOOL_NAME = "suggest_live_help";

export const LIVE_HELP_TOOL_ARGUMENTS = z.object({
  reason: z.enum(ASSISTANT_LIVE_HELP_REASONS).openapi({
    description:
      "provider_side_issue: needs someone who can look at the provider. not_supported_here: Console or the assistant cannot do it. no_confident_answer: the tools and docs do not answer it. user_asked_for_a_person: the user asked for a human."
  })
});

export type ReadToolName = keyof typeof READ_TOOL_ARGUMENTS;
export type ClientToolName = keyof typeof CLIENT_TOOL_ARGUMENTS;
export type ProposalActionType = keyof typeof PROPOSAL_TOOL_ARGUMENTS;
export type ReadToolArguments<T extends ReadToolName> = z.infer<(typeof READ_TOOL_ARGUMENTS)[T]>;
export type ClientToolArguments<T extends ClientToolName> = z.infer<(typeof CLIENT_TOOL_ARGUMENTS)[T]>;
export type ProposalArguments<T extends ProposalActionType> = z.infer<(typeof PROPOSAL_TOOL_ARGUMENTS)[T]>;
export type LiveHelpArguments = z.infer<typeof LIVE_HELP_TOOL_ARGUMENTS>;
