import { z } from "@hono/zod-openapi";
import { isHttpError } from "http-errors";
import { randomUUID } from "node:crypto";
import { inject, singleton } from "tsyringe";
import { ZodError, type ZodIssue } from "zod";

import { type CreateLogger, LOGGER_FACTORY } from "@src/core";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { type AssistantAction, type AssistantDiagnosis, AssistantDiagnosisSchema } from "@src/feedback/http-schemas/assistant-action.schema";
import type { AssistantLiveHelpReason } from "@src/feedback/http-schemas/assistant-conversation.schema";
import { assistantKnowledge } from "@src/feedback/lib/assistant-knowledge/assistant-knowledge";
import { AssistantProposalWithheldError, AssistantToolError } from "@src/feedback/lib/assistant-tool-error/assistant-tool-error";
import {
  CLIENT_TOOL_ARGUMENTS,
  type ClientToolArguments,
  type ClientToolName,
  LIVE_HELP_TOOL_ARGUMENTS,
  type LIVE_HELP_TOOL_NAME,
  PROPOSAL_TOOL_ARGUMENTS,
  READ_TOOL_ARGUMENTS,
  type ReadToolArguments,
  type ReadToolName
} from "@src/feedback/lib/assistant-tools/assistant-tool-arguments";
import {
  assistantChatTools,
  assistantChatToolsFor,
  CONSOLE_API_READ_TOOL_NAME,
  isClientToolName,
  isConfigureFormToolName,
  isLiveHelpToolName,
  isReadToolName,
  proposalActionTypeOf,
  splitProposalArguments
} from "@src/feedback/lib/assistant-tools/assistant-tools";
import { redactSecretFields, redactSecrets } from "@src/feedback/lib/redact-secrets/redact-secrets";
import type { ChatTool, ChatToolCall } from "@src/feedback/services/akashml-client/akashml.client";
import { AssistantAccountToolsService } from "@src/feedback/services/assistant-account-tools/assistant-account-tools.service";
import { AssistantBidToolsService } from "@src/feedback/services/assistant-bid-tools/assistant-bid-tools.service";
import { AssistantConsoleApiService } from "@src/feedback/services/assistant-console-api/assistant-console-api.service";
import { AssistantDeploymentToolsService } from "@src/feedback/services/assistant-deployment-tools/assistant-deployment-tools.service";
import { AssistantProposalService, type ProposalContext } from "@src/feedback/services/assistant-proposal/assistant-proposal.service";

export const MAX_TOOL_RESULT_LENGTH = 8_000;
const TRUNCATION_MARK = "...[truncated]";
const DiagnosisArgumentSchema = z.object({ diagnosis: AssistantDiagnosisSchema.optional() });
const FAILED_TOOL_MESSAGE = "The tool failed. Tell the user this data could not be read right now.";
const WITHHELD_PROPOSAL_NOTE =
  "No provider can bid on this, so the user did not see a card. Propose an adjusted SDL that has bidders, keeping its price and denom: drop placement attributes no audited provider signed, change resources the user did not ask for, or pick another template, after at most two availability checks. If nothing fits, say which requirement no provider meets right now, and offer request_hardware or a smaller alternative.";
const TEMPLATE_SDL_LEFT_OUT_NOTE = "The template's SDL is too long to include here, so pick another template or explain why nothing fits.";
const RETRY_ONCE_HINT = "Call it once more with corrected arguments, or answer without it.";
const CONFIGURE_FORM_CLOSED_MESSAGE =
  "The configure page is not open in the user's browser, so its form cannot be read or edited. Answer without it, or ask the user to open the configure page.";

export type ClientToolCall = { [K in ClientToolName]: { id: string; name: K; arguments: ClientToolArguments<K> } }[ClientToolName];

export type ToolOutcome =
  | { kind: "result"; content: string; summary: string; ok: boolean }
  | { kind: "proposal"; content: string; summary: string; ok: true; proposalId: string; action: AssistantAction; diagnosis?: AssistantDiagnosis }
  | { kind: "live_help"; content: string; reason: AssistantLiveHelpReason }
  | { kind: "client"; call: ClientToolCall };

export function truncated(text: string, maxLength: number): string {
  return text.length <= maxLength ? text : `${text.slice(0, maxLength - TRUNCATION_MARK.length)}${TRUNCATION_MARK}`;
}

/** Tool results reach the model as JSON data, redacted and bounded, so their content cannot pass for instructions or flood the context. */
export function toolContentOf(tool: string, payload: ToolPayload): string {
  return truncated(serializedResultOf(tool, payload), MAX_TOOL_RESULT_LENGTH);
}

/** Redacted as parsed JSON and serialized again, since a redaction over the JSON text can remove the backslash that keeps an author's quote inside its string. */
function serializedResultOf(tool: string, payload: ToolPayload): string {
  return JSON.stringify(redactSecretFields(asJsonData({ tool, ...payload })));
}

/** Dates and anything else with its own JSON form take that form first, or the redaction would walk them as empty objects. */
function asJsonData(value: object): unknown {
  return JSON.parse(JSON.stringify(value));
}

type ToolPayload = { data: unknown; untrustedData?: unknown } | { untrustedData: unknown } | { error: string; untrustedData?: unknown };

/** Reads whose content only Console wrote, so they stay under data while every other read reaches the model as untrustedData. */
export const FIRST_PARTY_READ_TOOLS: ReadonlySet<ReadToolName> = new Set<ReadToolName>(["search_docs"]);

export function readContentOf(tool: ReadToolName, data: unknown): string {
  return toolContentOf(tool, FIRST_PARTY_READ_TOOLS.has(tool) ? { data } : { untrustedData: data });
}

function fitsToolResult(tool: string, payload: ToolPayload): boolean {
  return serializedResultOf(tool, payload).length <= MAX_TOOL_RESULT_LENGTH;
}

/** Only Console's note stays under data since the screening result quotes the SDL, and an SDL too long for the cap is left out rather than cut into broken JSON. */
export function withheldContentOf(tool: string, { templateSdl, ...feedback }: Record<string, unknown>): string {
  const payload = { data: { shownToUser: false, note: WITHHELD_PROPOSAL_NOTE }, untrustedData: { ...feedback, templateSdl } };
  if (fitsToolResult(tool, payload)) return toolContentOf(tool, payload);

  return toolContentOf(tool, { data: { shownToUser: false, note: `${WITHHELD_PROPOSAL_NOTE} ${TEMPLATE_SDL_LEFT_OUT_NOTE}` }, untrustedData: feedback });
}

type DedicatedReadToolName = Exclude<ReadToolName, typeof CONSOLE_API_READ_TOOL_NAME>;

function deploymentLabelOf(data: unknown): string {
  const name = (data as { name?: unknown } | null)?.name;
  return typeof name === "string" && name ? `deployment ${name}` : "your deployment";
}

/** Long enough for a model or app name, short enough to fit on a read chip. */
const MAX_SUMMARY_QUERY_LENGTH = 40;

function searchedFor(search: string, args: unknown): string {
  const query = redactSecrets((args as { query?: string }).query?.trim().replace(/\s+/g, " ") ?? "");
  if (!query) return search;

  const shownQuery = query.length <= MAX_SUMMARY_QUERY_LENGTH ? query : `${query.slice(0, MAX_SUMMARY_QUERY_LENGTH - 3).trimEnd()}...`;
  return `${search} for "${shownQuery}"`;
}

function deploymentsReadOf(args: unknown): string {
  const { state, search } = (args ?? {}) as { state?: string; search?: string };
  const deployments = state === "closed" ? "your closed deployments" : "your active deployments";
  return search ? searchedFor(`Searched ${deployments}`, { query: search }) : `Read ${deployments}`;
}

function summaryOf(name: DedicatedReadToolName, data: unknown, args: unknown): string {
  const deployment = deploymentLabelOf(data);
  const summaries: Record<DedicatedReadToolName, string> = {
    list_deployments: deploymentsReadOf(args),
    get_deployment: `Read ${deployment}`,
    get_bids: `Read the bids on ${deployment}`,
    get_balance_and_spend: "Read your balance and spend",
    get_lease_close_reason: `Read why ${deployment} closed`,
    list_templates: searchedFor("Searched the template gallery", args),
    search_docs: searchedFor("Searched the Console docs", args),
    check_availability: "Checked which providers could bid"
  };

  return summaries[name];
}

const FAILED_SUMMARIES: Record<ReadToolName | ClientToolName | typeof LIVE_HELP_TOOL_NAME, string> = {
  list_deployments: "Could not read your deployments",
  get_deployment: "Could not read the deployment",
  get_bids: "Could not read the bids",
  get_balance_and_spend: "Could not read your balance and spend",
  get_lease_close_reason: "Could not read why the deployment closed",
  list_templates: "Could not search the template gallery",
  search_docs: "Could not search the Console docs",
  check_availability: "Could not check which providers could bid",
  read_console_api: "Could not read your Console data",
  read_logs: "Could not read the logs",
  read_events: "Could not read the events",
  read_configure_form: "Could not read the configure form",
  suggest_live_help: "Could not suggest live help"
};

function failedSummaryOf(name: string): string {
  if (Object.hasOwn(FAILED_SUMMARIES, name)) return FAILED_SUMMARIES[name as keyof typeof FAILED_SUMMARIES];

  const type = proposalActionTypeOf(name);
  return type ? `Could not propose ${type.replaceAll("_", " ")}` : "Could not use a tool Sidekick does not have";
}

/** Evidence is quoted from logs and events the user's workload wrote, so it is redacted like any tool result before the user or the team sees it. */
function redactedDiagnosisOf(diagnosis: unknown): AssistantDiagnosis | undefined {
  const parsed = DiagnosisArgumentSchema.parse({ diagnosis }).diagnosis;
  if (!parsed) return undefined;

  const evidence = parsed.evidence.filter(line => line.trim());
  return evidence.length > 0 ? { summary: redactSecrets(parsed.summary), evidence: evidence.map(redactSecrets) } : undefined;
}

interface Rejection {
  error: string;
  untrustedData?: string;
}

/** A client error's message can pass on what a provider or the chain answered, so it reaches the model as untrusted data. */
export function rejectionOf(error: unknown): Rejection | null {
  if (error instanceof AssistantToolError) return { error: error.message, untrustedData: error.untrustedDetail };
  if (isHttpError(error) && error.status < 500) return { error: `Console refused this call with status ${error.status}.`, untrustedData: error.message };

  return null;
}

/** A YAML parse error quotes the SDL lines around the fault after its first line, so only that first line reaches the logs. */
function loggedRejectionOf({ error, untrustedData }: Rejection): string {
  const rejection = untrustedData === undefined ? error : `${error} ${untrustedData}`;
  return redactSecrets(rejection.split("\n", 1)[0]);
}

class AssistantToolArgumentsRejectedError extends Error {
  constructor(readonly issues: ZodIssue[]) {
    super("The tool arguments were rejected");
  }
}

/** Only argument validation counts as a rejection, so a schema error from a downstream service still reads as a tool failure. */
function validArguments<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (error instanceof ZodError) throw new AssistantToolArgumentsRejectedError(error.issues);
    throw error;
  }
}

function parsedArguments(call: ChatToolCall): unknown {
  try {
    return JSON.parse(call.function.arguments || "{}");
  } catch {
    throw new AssistantToolArgumentsRejectedError([{ code: "custom", path: [], message: "The arguments are not valid JSON" }]);
  }
}

function propertyNamesOf(schema: unknown): string[] {
  if (!schema || typeof schema !== "object") return [];

  const { properties } = schema as { properties?: object };
  return [...Object.keys(properties ?? {}), ...Object.values(schema).flatMap(propertyNamesOf)];
}

/** Record keys such as service names come from the arguments, so only the tools' own parameter names reach the log. */
function loggedPathOf(path: PropertyKey[]): string {
  const parameterNames = new Set(assistantChatTools().flatMap(tool => propertyNamesOf(tool.function.parameters)));
  return path.map(segment => (typeof segment === "number" || parameterNames.has(String(segment)) ? String(segment) : "*")).join(".") || "(root)";
}

@singleton()
export class AssistantToolRunnerService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly deploymentTools: AssistantDeploymentToolsService,
    private readonly bidTools: AssistantBidToolsService,
    private readonly accountTools: AssistantAccountToolsService,
    private readonly consoleApi: AssistantConsoleApiService,
    private readonly proposalService: AssistantProposalService,
    private readonly featureFlags: FeatureFlagsService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: AssistantToolRunnerService.name });
  }

  /** Falls back to the tools without the route catalog, so a docs outage costs the assistant one tool's catalog rather than the turn. */
  async chatTools({ configureFormOpen }: { configureFormOpen: boolean }): Promise<ChatTool[]> {
    const communityTemplates = this.featureFlags.isEnabled(FeatureFlags.TEMPLATE_MARKETPLACE);

    try {
      return assistantChatToolsFor({ configureFormOpen, communityTemplates, consoleApiCatalog: await this.consoleApi.catalog() });
    } catch (error) {
      this.#logger.warn({ event: "ASSISTANT_CONSOLE_API_CATALOG_FAILED", error });
      return assistantChatToolsFor({ configureFormOpen, communityTemplates });
    }
  }

  async run(call: ChatToolCall, context: ProposalContext): Promise<ToolOutcome> {
    const name = call.function.name;

    try {
      return await this.#run(call, context);
    } catch (error) {
      if (error instanceof AssistantProposalWithheldError) {
        return {
          kind: "result",
          content: withheldContentOf(name, error.feedback),
          summary: "Held back a proposal no provider can bid on",
          ok: false
        };
      }

      return { kind: "result", content: toolContentOf(name, this.#rejectionPayloadOf(name, error)), summary: failedSummaryOf(name), ok: false };
    }
  }

  async #run(call: ChatToolCall, context: ProposalContext): Promise<ToolOutcome> {
    const name = call.function.name;
    const args = parsedArguments(call);
    if (isConfigureFormToolName(name) && !context.configureFormOpen) throw new AssistantToolError(CONFIGURE_FORM_CLOSED_MESSAGE);

    if (isReadToolName(name)) {
      const parsed = validArguments(() => READ_TOOL_ARGUMENTS[name].parse(args));
      const { data, summary } =
        name === CONSOLE_API_READ_TOOL_NAME
          ? await this.consoleApi.read(parsed as ReadToolArguments<typeof CONSOLE_API_READ_TOOL_NAME>)
          : await this.#summarizedRead(name, parsed, context);

      return { kind: "result", content: readContentOf(name, data), summary, ok: true };
    }

    if (isClientToolName(name)) {
      return { kind: "client", call: { id: call.id, name, arguments: validArguments(() => CLIENT_TOOL_ARGUMENTS[name].parse(args)) } as ClientToolCall };
    }

    if (isLiveHelpToolName(name)) {
      const { reason } = validArguments(() => LIVE_HELP_TOOL_ARGUMENTS.parse(args));
      return {
        kind: "live_help",
        content: toolContentOf(name, {
          data: { shownToUser: true, note: "The user now sees a Discord card. Ask one or two short questions about what they were trying to do." }
        }),
        reason
      };
    }

    const type = proposalActionTypeOf(name);
    if (!type) throw new AssistantToolError(`There is no tool named ${name}.`);

    const { actionArguments, diagnosis } = splitProposalArguments(type, args);
    const redactedDiagnosis = validArguments(() => redactedDiagnosisOf(diagnosis));
    const action = await this.proposalService.propose(
      type,
      validArguments(() => PROPOSAL_TOOL_ARGUMENTS[type].parse(actionArguments)),
      context
    );
    const proposalId = randomUUID();

    return {
      kind: "proposal",
      content: toolContentOf(name, { data: { proposalId, shownToUser: true, note: "The user now sees a card and decides. Do not claim it is done." } }),
      summary: `Proposed ${type.replaceAll("_", " ")}`,
      ok: true,
      proposalId,
      action,
      ...(redactedDiagnosis && { diagnosis: redactedDiagnosis })
    };
  }

  async #summarizedRead(name: DedicatedReadToolName, args: unknown, context: ProposalContext): Promise<{ data: unknown; summary: string }> {
    const data = await this.#read(name, args, context);
    return { data, summary: summaryOf(name, data, args) };
  }

  async #read(name: DedicatedReadToolName, args: unknown, context: ProposalContext): Promise<unknown> {
    switch (name) {
      case "list_deployments":
        return await this.deploymentTools.listDeployments(args as ReadToolArguments<"list_deployments">);
      case "get_deployment":
        return await this.deploymentTools.getDeployment(args as ReadToolArguments<"get_deployment">);
      case "get_lease_close_reason":
        return await this.deploymentTools.getLeaseCloseReason(args as ReadToolArguments<"get_lease_close_reason">);
      case "get_bids":
        return await this.bidTools.getBids(args as ReadToolArguments<"get_bids">);
      case "get_balance_and_spend":
        return await this.accountTools.getBalanceAndSpend(args as ReadToolArguments<"get_balance_and_spend">);
      case "list_templates":
        return await this.accountTools.listTemplates(args as ReadToolArguments<"list_templates">);
      case "search_docs":
        return assistantKnowledge.search((args as ReadToolArguments<"search_docs">).query);
      case "check_availability":
        return await this.#checkAvailability(args as ReadToolArguments<"check_availability">, context);
    }
  }

  async #checkAvailability({ templateId, sdl }: ReadToolArguments<"check_availability">, context: ProposalContext) {
    if (templateId) this.accountTools.refuseMarketplaceTemplate(templateId);
    const checkedSdl = sdl ? this.proposalService.pricedSdl(sdl, context) : await this.accountTools.templateSdl(templateId as string);
    return await this.bidTools.checkAvailability(checkedSdl, { isTrialing: context.isTrialing === true });
  }

  #rejectionPayloadOf(tool: string, error: unknown): Rejection {
    if (error instanceof AssistantToolArgumentsRejectedError) return { error: this.#rejectedArgumentsReasonOf(tool, error.issues) };
    const rejection = rejectionOf(error);
    if (rejection === null) {
      this.#logger.warn({ event: "ASSISTANT_TOOL_FAILED", tool, error });
      return { error: FAILED_TOOL_MESSAGE };
    }

    this.#logger.info({ event: "ASSISTANT_TOOL_REJECTED", tool, reason: loggedRejectionOf(rejection) });
    return rejection;
  }

  /** Logs where the arguments failed but never their values, which can quote the user's own data. */
  #rejectedArgumentsReasonOf(tool: string, issues: ZodIssue[]): string {
    this.#logger.warn({ event: "ASSISTANT_TOOL_ARGUMENTS_REJECTED", tool, issues: issues.map(({ path, code }) => ({ path: loggedPathOf(path), code })) });

    return `Invalid arguments for ${tool}: ${issues.map(({ path, message }) => `${path.join(".") || "(root)"} ${message}`).join("; ")}. ${RETRY_ONCE_HINT}`;
  }
}
