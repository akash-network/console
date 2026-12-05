import { mock } from "@akashnetwork/dev-config/test/mock";
import { ApiError } from "@akashnetwork/openapi-sdk";
import { createProxy } from "@akashnetwork/react-query-proxy";
import type { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "bun:test";

import type { AssistantActionOf } from "@src/types/assistant";
import type { SdlSecretsSealContext } from "@src/utils/sdl/sealSdlSecrets";
import type { ActionCardChromeProps } from "../ActionCardChrome/ActionCardChrome";
import type { ActionCardDecision } from "../useActionCardDecision/useActionCardDecision";
import type { DEPENDENCIES } from "./CreateDeploymentCard";
import { CreateDeploymentCard } from "./CreateDeploymentCard";

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestContainerProvider } from "@tests/unit/TestContainerProvider";

type Action = AssistantActionOf<"create_deployment">;
type Container = ReturnType<typeof DEPENDENCIES.useServices>;

const SEAL_CONTEXT: SdlSecretsSealContext = { kid: "k-1", sub: "user-1", jwk: { kty: "RSA", n: "n", e: "AQAB" } };
const SDL = [
  'version: "2.0"',
  "services:",
  "  web:",
  "    image: vllm/vllm-openai:v0.6.3",
  "    expose:",
  "      - port: 8000",
  "        as: 80",
  "        accept:",
  "          - llama.example.com",
  "        to:",
  "          - global: true",
  "profiles:",
  "  compute:",
  "    web:",
  "      resources:",
  "        cpu:",
  "          units: 0.5",
  "        memory:",
  "          size: 512Mi",
  "        storage:",
  "          size: 2Gi",
  "  placement:",
  "    dcloud:",
  "      pricing:",
  "        web:",
  "          denom: uact",
  "          amount: 100000",
  "deployment:",
  "  web:",
  "    dcloud:",
  "      profile: web",
  "      count: 1",
  ""
].join("\n");
const WEB: Action["services"][number] = {
  service: "web",
  image: "vllm/vllm-openai:v0.6.3",
  resources: { cpu: 8, memory: "32Gi", storage: ["100Gi"], gpu: { units: 1, models: ["nvidia/rtx4090"] }, count: 1 }
};

const CPU_ONLY: Action["services"][number] = {
  service: "web",
  image: "nginx:1.25.3",
  resources: { cpu: 1, memory: "1Gi", storage: ["2Gi"], gpu: null, count: 1 }
};

describe("CreateDeploymentCard", () => {
  it("shows what will be deployed, how many providers can bid now and the runtime limit", () => {
    const { chromeProps, decision } = setup();

    expect(chromeProps()).toEqual(
      expect.objectContaining({
        title: "Deploy llama-8b-vllm",
        scope: "from template",
        tier: "confirm",
        decision,
        rows: [
          { label: "Image", value: "vllm/vllm-openai:v0.6.3" },
          { label: "GPU", value: "1× RTX4090" },
          { label: "CPU / memory / storage", value: "8 CPU / 32Gi / 100Gi" },
          { label: "Port", value: "8000 to 80 (HTTP)" },
          { label: "Providers able to bid now", value: "11" },
          { label: "Runtime limit", value: "4 hours" }
        ],
        costNote: "A provider is picked automatically. Billing starts when the lease starts.",
        confirmLabel: "Deploy"
      })
    );
  });

  it("shows the estimated cost before Deploy and says the lease runs at the winning bid", () => {
    const { chromeProps } = setup({ action: { services: [CPU_ONLY], cost: { estimatedUsdPerMonth: 6.01 } } });

    expect(chromeProps().rows).toEqual([
      { label: "Image", value: "nginx:1.25.3" },
      { label: "CPU / memory / storage", value: "1 CPU / 1Gi / 2Gi" },
      { label: "Port", value: "8000 to 80 (HTTP)" },
      { label: "Estimated cost", value: "About $6.01/month" },
      { label: "Providers able to bid now", value: "11" },
      { label: "Runtime limit", value: "4 hours" }
    ]);
    expect(chromeProps().costNote).toBe(
      "A provider is picked automatically, and the lease runs at the winning provider's bid. Billing starts when the lease starts."
    );
  });

  it.each([
    { case: "a GPU deployment", cost: { estimatedUsdPerMonth: null } },
    { case: "a proposal without a cost", cost: null },
    { case: "a proposal from an API that sends no cost", cost: undefined }
  ])("shows no dollar figure for $case", ({ cost }) => {
    const { chromeProps } = setup({ action: { cost } });

    expect((chromeProps().rows ?? []).filter(({ value }) => String(value).includes("$"))).toEqual([]);
    expect(chromeProps().costNote).toBe("A provider is picked automatically. Billing starts when the lease starts.");
  });

  it.each([
    {
      case: "with an estimate",
      cost: { estimatedUsdPerMonth: 6.01 },
      note: "You choose a provider after Deploy, and the lease runs at its bid. Billing starts when the lease starts."
    },
    { case: "without an estimate", cost: null, note: "You choose a provider after Deploy. Billing starts when the lease starts." }
  ])("says the user chooses the provider $case when Console doesn't pick providers for them", ({ cost, note }) => {
    const { chromeProps, useFlag } = setup({ action: { cost }, picksProviderAutomatically: false });

    expect(chromeProps().costNote).toBe(note);
    expect(useFlag).toHaveBeenCalledWith("background_auto_lease");
  });

  it("says the user chooses the provider once the deploy comes back without a background lease", async () => {
    const { chromeProps, createDeployment } = setup({ action: { cost: null } });
    createDeployment.mockResolvedValue({ data: { dseq: "1234", manifest: "m", activityId: "activity-1" } });

    await act(() => chromeProps().onConfirm!(""));

    expect(chromeProps().costNote).toBe("You choose a provider after Deploy. Billing starts when the lease starts.");
  });

  it("says a provider is picked automatically once the deploy comes back leased in the background", async () => {
    const { chromeProps } = setup({ action: { cost: null }, picksProviderAutomatically: false });

    await act(() => chromeProps().onConfirm!(""));

    expect(chromeProps().costNote).toBe("A provider is picked automatically. Billing starts when the lease starts.");
  });

  it("labels each service's rows and leaves out what the action doesn't carry", () => {
    const worker: Action["services"][number] = { service: "worker", image: null, resources: { cpu: 1, memory: "1Gi", storage: [], gpu: null, count: 3 } };
    const { chromeProps } = setup({ action: { name: null, templateId: null, providersAbleToBid: null, runtimeLimitHours: null, services: [WEB, worker] } });

    expect(chromeProps().title).toBe("Deploy web + worker");
    expect(chromeProps().scope).toBeUndefined();
    expect(chromeProps().rows).toEqual([
      { label: "web image", value: "vllm/vllm-openai:v0.6.3" },
      { label: "web gpu", value: "1× RTX4090" },
      { label: "web cpu / memory / storage", value: "8 CPU / 32Gi / 100Gi" },
      { label: "web port", value: "8000 to 80 (HTTP)" },
      { label: "worker image", value: "none" },
      { label: "worker cpu / memory / storage", value: "1 CPU / 1Gi / no storage" },
      { label: "worker replicas", value: "3" }
    ]);
  });

  it("shows the command, args and environment the SDL runs", () => {
    const sdl = SDL.replace(
      "    image: vllm/vllm-openai:v0.6.3\n",
      '    image: vllm/vllm-openai:v0.6.3\n    command:\n      - sh\n      - -c\n    args:\n      - "vllm serve --port 8000"\n    env:\n      - HF_TOKEN=hf_example\n      - MODEL=llama\n'
    );
    const { chromeProps } = setup({ action: { sdl, services: [CPU_ONLY], providersAbleToBid: null, runtimeLimitHours: null } });

    const rows = chromeProps().rows ?? [];
    expect(rows).toEqual([
      { label: "Image", value: "nginx:1.25.3" },
      { label: "Command", value: '["sh","-c"]' },
      { label: "Args", value: '["vllm serve --port 8000"]' },
      { label: "Environment", value: expect.anything() },
      { label: "CPU / memory / storage", value: "1 CPU / 1Gi / 2Gi" },
      { label: "Port", value: "8000 to 80 (HTTP)" }
    ]);

    render(<>{rows[3].value}</>);

    expect(screen.getByText("HF_TOKEN=hf_example")).toBeInTheDocument();
    expect(screen.getByText("MODEL=llama")).toBeInTheDocument();
  });

  it("lists a repeated environment entry once per occurrence without a duplicate key warning", () => {
    const sdl = SDL.replace("    image: vllm/vllm-openai:v0.6.3\n", "    image: vllm/vllm-openai:v0.6.3\n    env: [MODE=dev, MODE=dev]\n");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const { chromeProps } = setup({ action: { sdl, services: [CPU_ONLY] } });
    const environment = chromeProps().rows?.find(({ label }) => label === "Environment");

    render(<>{environment?.value}</>);

    expect(screen.getAllByText("MODE=dev")).toHaveLength(2);
    expect(consoleError.mock.calls.flat().join(" ")).not.toContain("same key");
    consoleError.mockRestore();
  });

  it("labels the command, args and environment of each service", () => {
    const sdl = SDL.replace(
      "    image: vllm/vllm-openai:v0.6.3\n",
      "    image: vllm/vllm-openai:v0.6.3\n    command: [sh]\n    args: [start]\n    env: [MODE=dev]\n"
    );
    const worker: Action["services"][number] = { ...CPU_ONLY, service: "worker" };
    const { chromeProps } = setup({ action: { sdl, services: [CPU_ONLY, worker] } });

    expect(chromeProps().rows?.map(({ label }) => label)).toEqual(expect.arrayContaining(["web command", "web args", "web environment", "worker image"]));
    expect(chromeProps().rows?.map(({ label }) => label)).not.toContain("worker command");
  });

  it("falls back to the action's rows when the SDL does not parse", () => {
    const { chromeProps } = setup({ action: { sdl: "services: [", services: [CPU_ONLY] } });

    expect(chromeProps().rows).toEqual([
      { label: "Image", value: "nginx:1.25.3" },
      { label: "CPU / memory / storage", value: "1 CPU / 1Gi / 2Gi" },
      { label: "Providers able to bid now", value: "11" },
      { label: "Runtime limit", value: "4 hours" }
    ]);
    expect(screen.getByText("Generated SDL")).toBeInTheDocument();
  });

  it("shows the generated SDL on request", async () => {
    setup();

    await userEvent.click(screen.getByText("Generated SDL"));

    expect(screen.getByText(/vllm\/vllm-openai:v0\.6\.3/, { selector: "pre" })).toBeVisible();
  });

  it("deploys the way one-click deploy does, sealed and leased in the background", async () => {
    const { chromeProps, createDeployment, sealSdlSecrets, recordOneClickDeploy, queryClient } = setup();

    await act(() => chromeProps().onConfirm!(""));

    expect(sealSdlSecrets).toHaveBeenCalledWith({ context: SEAL_CONTEXT, secrets: {}, sdl: SDL });
    expect(createDeployment).toHaveBeenCalledWith({
      async: "true",
      autoLease: "true",
      data: { sdl: SDL, sealedSecrets: "empty-seal", name: "llama-8b-vllm", templateId: "akash-network-awesome-akash-vllm", runtimeLimitHours: 4 }
    });
    expect(recordOneClickDeploy).toHaveBeenCalledWith("1234", "akash-network-awesome-akash-vllm");
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["v1", "listActivities"] });
    expect(chromeProps().successMessage).toBe("Deploying llama-8b-vllm. Console picks a provider and starts the lease. Follow it in Activities.");
  });

  it("reports the new deployment so the assistant can follow it", async () => {
    const { chromeProps } = setup();

    await expect(chromeProps().onConfirm!("")).resolves.toEqual({ dseq: "1234" });
  });

  it("leaves the optional fields out of the create when the action has none", async () => {
    const { chromeProps, createDeployment, recordOneClickDeploy } = setup({ action: { name: null, templateId: null, runtimeLimitHours: null } });

    await act(() => chromeProps().onConfirm!(""));

    expect(createDeployment).toHaveBeenCalledWith(expect.objectContaining({ data: { sdl: SDL, sealedSecrets: "empty-seal" } }));
    expect(recordOneClickDeploy).toHaveBeenCalledWith("1234", undefined);
    expect(chromeProps().successMessage).toBe("Deploying web. Console picks a provider and starts the lease. Follow it in Activities.");
  });

  it("points to choosing a provider in the editor, carrying the SDL, when Console doesn't lease it in the background", async () => {
    const { chromeProps, createDeployment, recordOneClickDeploy, createConfigureDraft } = setup({ decisionStatus: "succeeded" });
    createDeployment.mockResolvedValue({ data: { dseq: "1234", manifest: "m", activityId: "activity-1" } });

    await act(() => chromeProps().onConfirm!(""));

    expect(recordOneClickDeploy).not.toHaveBeenCalled();
    expect(createConfigureDraft).toHaveBeenCalledWith(SDL, { name: "llama-8b-vllm", runtimeLimitHours: 4 });
    expect(chromeProps().successMessage).toBe("Created llama-8b-vllm. Choose a provider to start it.");
    expect(screen.getByRole("link", { name: "Choose a provider" })).toHaveAttribute("href", "/new-deployment/configure/1234?draftId=draft-1");
  });

  it("has the assistant follow a deployment Console doesn't lease into the editor, where its bids come in", async () => {
    const { chromeProps, createDeployment } = setup({ action: { templateId: null } });
    createDeployment.mockResolvedValue({ data: { dseq: "1234", manifest: "m", activityId: "activity-1", autoLease: false } });

    await expect(chromeProps().onConfirm!("")).resolves.toEqual({ dseq: "1234", followUrl: "/new-deployment/configure/1234?draftId=draft-1" });
  });

  it("starts no draft for a deployment Console leases in the background", async () => {
    const { chromeProps, createConfigureDraft } = setup();

    await act(() => chromeProps().onConfirm!(""));

    expect(createConfigureDraft).not.toHaveBeenCalled();
  });

  it("leaves the provider pick to Console unless the user asks to choose it", () => {
    setup();

    expect(screen.getByRole("checkbox", { name: "Let me choose the provider" })).not.toBeChecked();
  });

  it("deploys without a background lease and points to choosing a provider when the user asks to choose it", async () => {
    const { chromeProps, createDeployment, recordOneClickDeploy } = setup({ action: { cost: null } });
    createDeployment.mockResolvedValue({ data: { dseq: "1234", manifest: "m", activityId: "activity-1" } });

    await userEvent.click(screen.getByRole("checkbox", { name: "Let me choose the provider" }));

    expect(chromeProps().costNote).toBe("You choose a provider after Deploy. Billing starts when the lease starts.");
    await expect(act(() => chromeProps().onConfirm!(""))).resolves.toEqual({ dseq: "1234", followUrl: "/new-deployment/configure/1234?draftId=draft-1" });
    expect(createDeployment).toHaveBeenCalledWith({
      async: "true",
      data: { sdl: SDL, sealedSecrets: "empty-seal", name: "llama-8b-vllm", templateId: "akash-network-awesome-akash-vllm", runtimeLimitHours: 4 }
    });
    expect(recordOneClickDeploy).not.toHaveBeenCalled();
  });

  it("asks for the background lease again when the user unticks choosing the provider", async () => {
    const { chromeProps, createDeployment } = setup();
    const choose = screen.getByRole("checkbox", { name: "Let me choose the provider" });

    await userEvent.click(choose);
    await userEvent.click(choose);
    await act(() => chromeProps().onConfirm!(""));

    expect(createDeployment).toHaveBeenCalledWith(expect.objectContaining({ autoLease: "true" }));
  });

  it("offers no provider choice when Console can't pick providers for the user", () => {
    setup({ picksProviderAutomatically: false });

    expect(screen.queryByRole("checkbox", { name: "Let me choose the provider" })).not.toBeInTheDocument();
  });

  it.each(["running", "succeeded"] as const)("stops offering the provider choice once the card is %s", decisionStatus => {
    setup({ decisionStatus });

    expect(screen.queryByRole("checkbox", { name: "Let me choose the provider" })).not.toBeInTheDocument();
  });

  it("offers the provider choice again after a failed deploy", () => {
    setup({ decisionStatus: "failed" });

    expect(screen.getByRole("checkbox", { name: "Let me choose the provider" })).toBeInTheDocument();
  });

  it("watches the new deployment for bids, offering to ask why when none arrive", async () => {
    const { chromeProps, NoBidsYetNotice, continueConversation } = setup();
    expect(NoBidsYetNotice).not.toHaveBeenCalled();

    await act(() => chromeProps().onConfirm!(""));

    expect(NoBidsYetNotice).toHaveBeenLastCalledWith({ dseq: "1234", name: "llama-8b-vllm", continueConversation }, expect.anything());
  });

  it("explains a project budget refusal", async () => {
    const { chromeProps, createDeployment } = setup();
    createDeployment.mockRejectedValue(new ApiError(403, { code: "project_budget_exceeded", message: "over budget" }, "403"));

    await expect(chromeProps().onConfirm!("")).rejects.toThrow(
      "Starting this deployment would take the project past its monthly budget. An owner or admin can raise the budget."
    );
  });

  it("lets other refusals reach the card", async () => {
    const { chromeProps, createDeployment } = setup();
    const refusal = new ApiError(400, { message: "invalid SDL" }, "400");
    createDeployment.mockRejectedValue(refusal);

    await expect(chromeProps().onConfirm!("")).rejects.toBe(refusal);
  });

  it("opens the SDL in the editor as a draft", async () => {
    const { createConfigureDraft, router, openInEditor } = setup();

    await openInEditor();

    expect(createConfigureDraft).toHaveBeenCalledWith(SDL, { name: "llama-8b-vllm", runtimeLimitHours: 4 });
    expect(router.push).toHaveBeenCalledWith("/new-deployment/configure?templateId=akash-network-awesome-akash-vllm&draftId=draft-1");
  });

  it("opens an unnamed SDL in the editor without a name", async () => {
    const { createConfigureDraft, openInEditor } = setup({ action: { name: null, runtimeLimitHours: null } });

    await openInEditor();

    expect(createConfigureDraft).toHaveBeenCalledWith(SDL, {});
  });

  it("refuses an SDL the editor can't import instead of opening a blank deployment", async () => {
    const { createConfigureDraft, router, openInEditor } = setup({
      action: { sdl: SDL.replace("    dcloud:\n      profile", "    elsewhere:\n      profile") }
    });

    await expect(openInEditor()).rejects.toThrow("The editor can't open this SDL. Unable to find placement: elsewhere");
    expect(createConfigureDraft).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("says the SDL opened in the editor once it has", () => {
    const { chromeProps } = setup({ decisionStatus: "succeeded" });

    expect(chromeProps().successMessage).toBe("Opened in the editor. Review and deploy from there.");
  });

  it("stops offering the editor once deploying", () => {
    setup({ decisionStatus: "running" });

    expect(screen.queryByRole("button", { name: "Open in editor" })).not.toBeInTheDocument();
  });

  function setup(input: { action?: Partial<Action>; decisionStatus?: ActionCardDecision["status"]; picksProviderAutomatically?: boolean } = {}) {
    const action: Action = {
      type: "create_deployment",
      tier: "confirm",
      templateId: "akash-network-awesome-akash-vllm",
      sdl: SDL,
      name: "llama-8b-vllm",
      runtimeLimitHours: 4,
      services: [WEB],
      providersAbleToBid: 11,
      ...input.action
    };
    const createDeployment = vi.fn<(input: unknown) => Promise<{ data: Record<string, unknown> }>>(async () => ({
      data: { dseq: "1234", manifest: "m", activityId: "activity-1", autoLease: true }
    }));
    const getSDLSecretsContext = vi.fn(async () => ({ data: SEAL_CONTEXT }));
    const api = createProxy({ v1: { createDeployment, getSDLSecretsContext, listActivities: vi.fn() } }) as unknown as Container["api"];
    const queryClient = mock<QueryClient>({ invalidateQueries: vi.fn(async () => undefined) });
    const router = mock<ReturnType<typeof DEPENDENCIES.useRouter>>();
    const recordOneClickDeploy = vi.fn();
    const useFlag = vi.fn<typeof DEPENDENCIES.useFlag>(() => input.picksProviderAutomatically ?? true);
    const sealSdlSecrets = vi.fn<typeof DEPENDENCIES.sealSdlSecrets>(async () => "empty-seal");
    const createConfigureDraft = vi.fn<typeof DEPENDENCIES.createConfigureDraft>(() => "draft-1");
    const ActionCardChrome = vi.fn((props: ActionCardChromeProps) => <>{props.children}</>);
    const NoBidsYetNotice = vi.fn<typeof DEPENDENCIES.NoBidsYetNotice>(() => null);
    const continueConversation = vi.fn();
    const decision = mock<ActionCardDecision>({ status: input.decisionStatus ?? "pending" });

    render(
      <TestContainerProvider>
        <CreateDeploymentCard
          action={action}
          decision={decision}
          continueConversation={continueConversation}
          dependencies={{
            useServices: () => Object.assign(mock<Container>(), { api }),
            useQueryClient: () => queryClient,
            useRouter: () => router,
            useRecordOneClickDeploy: () => recordOneClickDeploy,
            useFlag,
            ActionCardChrome: ActionCardChrome as unknown as typeof DEPENDENCIES.ActionCardChrome,
            NoBidsYetNotice,
            sealSdlSecrets,
            createConfigureDraft
          }}
        />
      </TestContainerProvider>
    );

    const openInEditor = async () => {
      await userEvent.click(screen.getByRole("button", { name: "Open in editor" }));
      const [run] = decision.confirm.mock.lastCall!;
      return run();
    };

    return {
      chromeProps: () => ActionCardChrome.mock.lastCall![0],
      openInEditor,
      createDeployment,
      sealSdlSecrets,
      recordOneClickDeploy,
      useFlag,
      queryClient,
      router,
      createConfigureDraft,
      decision,
      NoBidsYetNotice,
      continueConversation
    };
  }
});
