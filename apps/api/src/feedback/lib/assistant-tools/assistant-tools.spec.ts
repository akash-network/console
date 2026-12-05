import { z } from "@hono/zod-openapi";
import { describe, expect, it } from "bun:test";

import { CLIENT_TOOL_ARGUMENTS, PROPOSAL_TOOL_ARGUMENTS, READ_TOOL_ARGUMENTS } from "./assistant-tool-arguments";
import {
  assistantChatTools,
  assistantChatToolsFor,
  buildAssistantChatTools,
  isAssistantToolName,
  isClientToolName,
  isConfigureFormToolName,
  isLiveHelpToolName,
  isReadToolName,
  jsonSchemaOf,
  proposalActionTypeOf,
  proposalToolNameOf,
  splitProposalArguments
} from "./assistant-tools";

describe("assistant tools", () => {
  it("names proposal tools after their action and reads them back", () => {
    expect(proposalToolNameOf("close_deployment")).toBe("propose_close_deployment");
    expect(proposalActionTypeOf("propose_close_deployment")).toBe("close_deployment");
    expect(proposalActionTypeOf("propose_shell")).toBeNull();
    expect(proposalActionTypeOf("close_deployment")).toBeNull();
    expect(proposalActionTypeOf("propose_toString")).toBeNull();
  });

  it("tells read and client tools apart without matching inherited names", () => {
    expect(isReadToolName("get_bids")).toBe(true);
    expect(isReadToolName("read_logs")).toBe(false);
    expect(isReadToolName("toString")).toBe(false);
    expect(isClientToolName("read_logs")).toBe(true);
    expect(isClientToolName("get_bids")).toBe(false);
    expect(isClientToolName("constructor")).toBe(false);
  });

  it("recognizes every offered tool name and nothing else", () => {
    expect(buildAssistantChatTools().filter(tool => !isAssistantToolName(tool.function.name))).toEqual([]);
    expect(isAssistantToolName("propose_shell")).toBe(false);
    expect(isAssistantToolName("toString")).toBe(false);
    expect(isAssistantToolName("propose_toString")).toBe(false);
    expect(isAssistantToolName("get_bids MARKER-7f3a")).toBe(false);
  });

  it("converts a schema to plain JSON schema", () => {
    expect(jsonSchemaOf(z.object({ dseq: z.string(), count: z.number().int().optional() }))).toEqual({
      type: "object",
      properties: { dseq: { type: "string" }, count: { type: "integer" } },
      required: ["dseq"]
    });
  });

  it("recognizes only the live help tool as live help", () => {
    expect(isLiveHelpToolName("suggest_live_help")).toBe(true);
    expect(isLiveHelpToolName("propose_suggest_live_help")).toBe(false);
  });

  it("splits a fix's diagnosis from the action's arguments", () => {
    const diagnosis = { summary: "Out of memory", evidence: ["OOMKilled"] };

    expect(splitProposalArguments("redeploy_with_resources", { dseq: "42", diagnosis })).toEqual({ actionArguments: { dseq: "42" }, diagnosis });
    expect(splitProposalArguments("redeploy_with_resources", { dseq: "42" })).toEqual({ actionArguments: { dseq: "42" }, diagnosis: undefined });
    expect(splitProposalArguments("redeploy_with_resources", ["42"])).toEqual({ actionArguments: ["42"], diagnosis: undefined });
    expect(splitProposalArguments("redeploy_with_resources", null)).toEqual({ actionArguments: null, diagnosis: undefined });
  });

  it("drops the diagnosis of a proposal that fixes nothing", () => {
    const diagnosis = { summary: "User wants a Hello World app deployed.", evidence: [] };

    expect(splitProposalArguments("create_deployment", { templateId: "hello", diagnosis })).toEqual({
      actionArguments: { templateId: "hello" },
      diagnosis: undefined
    });
  });

  it("keeps an editor diagnosis only when the editor opens an existing deployment", () => {
    const diagnosis = { summary: "The provider closed the lease.", evidence: ["lease closed: insufficient funds"] };

    expect(splitProposalArguments("open_in_editor", { dseq: "42", diagnosis })).toEqual({ actionArguments: { dseq: "42" }, diagnosis });
    expect(splitProposalArguments("open_in_editor", { templateId: "hello", diagnosis })).toEqual({
      actionArguments: { templateId: "hello" },
      diagnosis: undefined
    });
    expect(splitProposalArguments("open_in_editor", { sdl: "version: '2.0'", diagnosis })).toEqual({
      actionArguments: { sdl: "version: '2.0'" },
      diagnosis: undefined
    });
  });

  it("offers every read, client and proposal tool once, with a description and no references", () => {
    const tools = buildAssistantChatTools();
    const names = tools.map(({ function: { name } }) => name);

    expect(names).toEqual([
      ...Object.keys(READ_TOOL_ARGUMENTS),
      ...Object.keys(CLIENT_TOOL_ARGUMENTS),
      ...Object.keys(PROPOSAL_TOOL_ARGUMENTS).map(type => `propose_${type}`),
      "suggest_live_help"
    ]);
    expect(tools.every(({ type, function: { description, parameters } }) => type === "function" && !!description && parameters.type === "object")).toBe(true);
    expect(JSON.stringify(tools)).not.toContain("$ref");
  });

  it("builds the offered tools once and reuses them", () => {
    const tools = assistantChatTools();

    expect(assistantChatTools()).toBe(tools);
    expect(tools).toEqual(buildAssistantChatTools());
  });

  it("offers the configure form tools only while the form is open", () => {
    const namesWhenClosed = assistantChatToolsFor({ configureFormOpen: false }).map(({ function: { name } }) => name);

    expect(assistantChatToolsFor({ configureFormOpen: true })).toBe(assistantChatTools());
    expect(assistantChatToolsFor({ configureFormOpen: false })).toBe(assistantChatToolsFor({ configureFormOpen: false }));
    expect(namesWhenClosed).toEqual(
      assistantChatTools()
        .map(({ function: { name } }) => name)
        .filter(name => name !== "read_configure_form" && name !== "propose_edit_configure_form")
    );
    expect(isConfigureFormToolName("read_configure_form")).toBe(true);
    expect(isConfigureFormToolName("propose_edit_configure_form")).toBe(true);
    expect(isConfigureFormToolName("read_logs")).toBe(false);
  });

  it("offers the template search as it always was while the template marketplace is off", () => {
    const search = assistantChatToolsFor({ configureFormOpen: true }).find(({ function: { name } }) => name === "list_templates");

    expect(search?.function.description).toBe(
      "Searches Console's own templates and the template gallery by name and summary. Each template has a source: console (built by Console), console_curated (recommended by Console) or community."
    );
    expect(Object.keys(search?.function.parameters.properties as object)).toEqual(["query"]);
    expect(JSON.stringify(assistantChatTools())).not.toContain("includeCommunity");
    expect(assistantChatToolsFor({ configureFormOpen: true, communityTemplates: false })).toBe(assistantChatTools());
  });

  it("builds the template search without the community parameter and every other read tool with all of its own", () => {
    const parametersOf = (toolName: string) =>
      Object.keys(buildAssistantChatTools().find(({ function: { name } }) => name === toolName)?.function.parameters.properties as object);

    expect(parametersOf("list_templates")).toEqual(["query"]);
    expect(parametersOf("list_deployments")).toEqual(["state", "search"]);
    expect(parametersOf("check_availability")).toEqual(["templateId", "sdl"]);
    expect(parametersOf("read_console_api")).toEqual(["path", "query"]);
  });

  it("offers community templates in the template search, as unreviewed and for Configure only, while the template marketplace is on", () => {
    const tools = assistantChatToolsFor({ configureFormOpen: true, communityTemplates: true });
    const search = tools.find(({ function: { name } }) => name === "list_templates");

    expect(search?.function.parameters.properties).toEqual({
      query: { type: "string", maxLength: 300, description: "Words to match, such as a model or app name" },
      includeCommunity: {
        type: "boolean",
        description:
          "Also lists community templates, which Akash has not reviewed. Set it only when the user asks for community templates or no other template fits."
      }
    });
    expect(search?.function.parameters.required).toBeUndefined();
    expect(search?.function.description).toMatch(/community \(published by another user\)/);
    expect(search?.function.description).toMatch(/reviewedByAkash says whether Akash reviewed it/);
    expect(search?.function.description).toMatch(/Community templates are listed only with includeCommunity; suggest the others first/);
    expect(search?.function.description).toMatch(/say that Akash has not reviewed a community template whenever you name one/);
    expect(search?.function.description).toMatch(/never deployed or screened from a card: propose it with propose_open_in_editor and its templateId alone/);
    expect(tools.filter(tool => tool !== search)).toEqual(assistantChatTools().filter(({ function: { name } }) => name !== "list_templates"));
    expect(tools.map(({ function: { name } }) => name)).toEqual(assistantChatTools().map(({ function: { name } }) => name));
  });

  it("offers the community search without the configure form tools and with the catalog too", () => {
    const tools = assistantChatToolsFor({ configureFormOpen: false, communityTemplates: true, consoleApiCatalog: "Projects: /v1/projects" });

    expect(tools.map(({ function: { name } }) => name)).toEqual(assistantChatToolsFor({ configureFormOpen: false }).map(({ function: { name } }) => name));
    expect(JSON.stringify(tools.find(({ function: { name } }) => name === "list_templates"))).toContain("includeCommunity");
    expect(tools.find(({ function: { name } }) => name === "read_console_api")?.function.description).toMatch(/\nProjects: \/v1\/projects$/);
  });

  it("takes a form edit that names fields to change, never pricing", () => {
    const edit = PROPOSAL_TOOL_ARGUMENTS.edit_configure_form;

    expect(
      edit.parse({
        reason: "9 providers can bid without persistent storage",
        services: { web: { memory: "512Mi", persistentStorage: { remove: true } } },
        placements: { dcloud: { attributes: [] } }
      })
    ).toEqual({
      reason: "9 providers can bid without persistent storage",
      services: { web: { memory: "512Mi", persistentStorage: { remove: true } } },
      placements: { dcloud: { attributes: [] } }
    });
    expect(edit.safeParse({ reason: "cheaper", services: { web: { pricing: { amount: 1 } } } }).success).toBe(false);
    expect(edit.safeParse({ reason: "nothing" }).success).toBe(false);
    expect(edit.safeParse({ reason: "nothing", services: {}, placements: {} }).success).toBe(false);
    expect(edit.safeParse({ reason: "ssd", placements: { dcloud: {} } }).success).toBe(false);
    expect(edit.safeParse({ reason: "ssd", services: { web: { memory: "1Gi" } }, placements: { dcloud: {} } }).success).toBe(false);
    expect(edit.safeParse({ reason: "any region", placements: { dcloud: { regions: [] } } }).success).toBe(true);
  });

  it("lets a fix carry an optional diagnosis next to its own arguments", () => {
    const parameters = buildAssistantChatTools().find(tool => tool.function.name === "propose_close_deployment")!.function.parameters;

    expect(parameters.required).toEqual(["dseq", "reason"]);
    expect(parameters.properties).toMatchObject({
      dseq: expect.objectContaining({ type: "string" }),
      diagnosis: {
        type: "object",
        description: expect.stringContaining("diagnosed"),
        properties: { summary: expect.objectContaining({ maxLength: 300 }), evidence: expect.objectContaining({ type: "array", maxItems: 6 }) },
        required: ["summary", "evidence"]
      }
    });
  });

  it("offers a diagnosis only on proposals that fix a problem", () => {
    const proposalsWithDiagnosis = buildAssistantChatTools()
      .filter(({ function: { name, parameters } }) => name.startsWith("propose_") && Object.hasOwn(parameters.properties as object, "diagnosis"))
      .map(({ function: { name } }) => name);

    expect(proposalsWithDiagnosis).toEqual([
      "propose_update_deployment",
      "propose_set_secret",
      "propose_set_registry_credentials",
      "propose_redeploy_with_resources",
      "propose_send_manifest_again",
      "propose_close_deployment",
      "propose_open_in_editor"
    ]);
  });

  it("asks for a typed reason when offering live help", () => {
    const parameters = buildAssistantChatTools().find(tool => tool.function.name === "suggest_live_help")!.function.parameters;

    expect(parameters).toMatchObject({
      required: ["reason"],
      properties: { reason: { type: "string", enum: ["provider_side_issue", "not_supported_here", "no_confident_answer", "user_asked_for_a_person"] } }
    });
  });

  it("offers no shell, deletion, role or key tools", () => {
    const names = buildAssistantChatTools().map(({ function: { name } }) => name);

    expect(names.filter(name => /shell|exec|delete|role|owner|api_key|payment_method/.test(name))).toEqual([]);
  });

  it("describes what each read tool returns", () => {
    const describe = (name: string) => buildAssistantChatTools().find(tool => tool.function.name === name)?.function.description;

    expect(describe("get_bids")).toMatch(/how many providers could bid/);
    expect(describe("read_logs")).toMatch(/untrusted/);
    expect(describe("propose_set_secret")).toMatch(/Only the name/);
    expect(describe("propose_create_deployment")).toMatch(/leases from the first provider that bids/);
  });
});
