import type { ReactElement, ReactNode } from "react";
import { useFormContext } from "react-hook-form";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it, onTestFinished, vi } from "bun:test";
import yaml from "js-yaml";

import type { DeployTarget } from "@src/hooks/useDeployTarget/useDeployTarget";
import type { SdlBuilderFormValuesType } from "@src/types";
import type { MarketplaceTemplate, TemplateAskedValue, TemplateVersionDetail } from "@src/types/marketplace-template";
import { importDeploymentState } from "../../importDeploymentState/importDeploymentState";
import type { DeploymentIntent } from "../../useDeploymentFlow/deploymentIntent";
import { useTemplateMode } from "../TemplateModeProvider/TemplateModeProvider";
import { ConfigureTemplateForm, DEPENDENCIES } from "./ConfigureTemplateForm";

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { buildProject } from "@tests/seeders/project";
import { buildMarketplaceTemplate, buildTemplateVersion } from "@tests/seeders/userTemplate";
import { MockComponents } from "@tests/unit/mocks";

const SDL = `version: "2.0"
services:
  web:
    image: ghcr.io/berriai/litellm:main-v1.52.0
    env:
      - MODEL=gpt-4o-mini
      - API_KEY=ac-secret://API_KEY
      - LOG_LEVEL=info
    expose:
      - port: 4000
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 1
        memory:
          size: 2Gi
        storage:
          size: 5Gi
  placement:
    dcloud:
      pricing:
        web:
          denom: uakt
          amount: 1000
deployment:
  web:
    dcloud:
      profile: web
      count: 1
`;

const SHARED_KEY_SDL = `version: "2.0"
services:
  web:
    image: ghcr.io/berriai/litellm:main-v1.52.0
    env:
      - API_KEY=ac-secret://API_KEY
      - LOG_LEVEL=info
    expose:
      - port: 4000
        as: 80
        to:
          - global: true
  worker:
    image: ghcr.io/berriai/litellm:main-v1.52.0
    env:
      - API_KEY=sk-plain-shared-value
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 1
        memory:
          size: 2Gi
        storage:
          size: 5Gi
    worker:
      resources:
        cpu:
          units: 1
        memory:
          size: 2Gi
        storage:
          size: 5Gi
  placement:
    dcloud:
      pricing:
        web:
          denom: uakt
          amount: 1000
        worker:
          denom: uakt
          amount: 1000
deployment:
  web:
    dcloud:
      profile: web
      count: 1
  worker:
    dcloud:
      profile: worker
      count: 1
`;

const MODEL_ASKED: TemplateAskedValue = {
  key: "MODEL",
  label: "Model",
  type: "text",
  default: "gpt-4o-mini",
  required: false,
  help: "Which model LiteLLM serves.",
  bindings: [{ service: "web", env: "MODEL" }]
};

const HELD_VERSION: Partial<TemplateVersionDetail> = {
  status: "held",
  holdReasons: [
    {
      kind: "image_repository_changed",
      message: "web now runs ghcr.io/acme/web:2.0, an image from a repository this template did not use before.",
      service: "web",
      image: "ghcr.io/acme/web:2.0"
    }
  ]
};

const FAILED_VERSION: Partial<TemplateVersionDetail> = {
  status: "failed_checks",
  checkResults: {
    ranAt: "2026-11-18T18:00:00.000Z",
    checks: [
      { key: "sdl_valid", status: "passed", issues: [] },
      { key: "fixed_tags", status: "failed", issues: [{ message: "webui uses open-webui:latest. Pick a version tag." }] }
    ]
  }
};

const RATE_LIMIT_MESSAGE = "You reached the limit of 60 saved versions per hour. Try again in 12 minutes.";

const RATE_LIMIT_REFUSAL = new ApiError(429, { code: "template_rate_limited", message: RATE_LIMIT_MESSAGE }, "POST → 429");

const QUOTA_MESSAGE =
  "Your organization reached its limit of 200 saved template versions. Delete templates you no longer need, or add credits to raise the limit to 10,000.";

const QUOTA_REFUSAL = new ApiError(403, { code: "template_quota_reached", message: QUOTA_MESSAGE }, "POST → 403");

const NEW_INTENT: DeploymentIntent = { templateMode: "new", draftId: "draft-1", sdlStrategy: "edit", bidStrategy: "select", vm: false, exampleImage: false };

describe(ConfigureTemplateForm.name, () => {
  it("saves a new template with only a title and opens its page", async () => {
    const { createTemplate, draft, router, allowLeaving, project } = setup({ intent: NEW_INTENT });

    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    const dialog = within(screen.getByRole("dialog", { name: "Save template" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Title" }), { target: { value: "Support chat" } });
    await act(() => fireEvent.click(dialog.getByRole("button", { name: "Save template" })));

    expect(createTemplate).toHaveBeenCalledTimes(1);
    const { data } = createTemplate.mock.calls[0][0];
    expect(data).toMatchObject({ title: "Support chat", projectId: project.id });
    expect(data.summary).toBeUndefined();
    expect(data.copiedFromId).toBeUndefined();
    expect(data.sdl).toContain("image: ghcr.io/berriai/litellm:main-v1.52.0");
    expect(data.askedValues).toEqual([{ key: "API_KEY", label: "API key", type: "secret", required: true, bindings: [{ service: "web", env: "API_KEY" }] }]);
    expect(draft.clear).toHaveBeenCalled();
    expect(allowLeaving).toHaveBeenCalled();
    expect(router.push).toHaveBeenCalledWith("/template/tpl-created");
  });

  it("sends the summary and the template it was copied from", async () => {
    const { createTemplate } = setup({ intent: { ...NEW_INTENT, copyFromTemplateId: "tpl-source", copyFromVersion: 2 } });

    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    const dialog = within(screen.getByRole("dialog", { name: "Save template" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Title" }), { target: { value: "Support chat" } });
    fireEvent.change(dialog.getByRole("textbox", { name: /Summary/ }), { target: { value: "Chat through one key." } });
    await act(() => fireEvent.click(dialog.getByRole("button", { name: "Save template" })));

    expect(createTemplate.mock.calls[0][0].data).toMatchObject({ summary: "Chat through one key.", copiedFromId: "tpl-source" });
  });

  it("never sends a typed secret value", async () => {
    const { createTemplate } = setup({ intent: NEW_INTENT });

    fireEvent.change(screen.getByRole("textbox", { name: "web API_KEY" }), { target: { value: "sk-typed-secret-value" } });
    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    const dialog = within(screen.getByRole("dialog", { name: "Save template" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Title" }), { target: { value: "Support chat" } });
    await act(() => fireEvent.click(dialog.getByRole("button", { name: "Save template" })));

    const input = createTemplate.mock.calls[0][0];
    expect(JSON.stringify(input)).not.toContain("sk-typed-secret-value");
    expect(input.data.sdl).toContain("API_KEY=ac-secret://API_KEY");
  });

  it("never sends a plain value typed for a key that is a secret in another service", async () => {
    const { createTemplate, SdlPreviewPane } = setup({ intent: NEW_INTENT, sdl: SHARED_KEY_SDL });
    expect(SdlPreviewPane.mock.lastCall?.[0].sdl).not.toContain("sk-plain-shared-value");

    fireEvent.change(screen.getByRole("textbox", { name: "worker API_KEY" }), { target: { value: "sk-typed-shared-value" } });
    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    const dialog = within(screen.getByRole("dialog", { name: "Save template" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Title" }), { target: { value: "Support chat" } });
    await act(() => fireEvent.click(dialog.getByRole("button", { name: "Save template" })));

    const input = createTemplate.mock.calls[0][0];
    expect(JSON.stringify(input)).not.toContain("sk-typed-shared-value");
    expect(input.data.askedValues).toEqual([
      expect.objectContaining({
        key: "API_KEY",
        type: "secret",
        bindings: [
          { service: "web", env: "API_KEY" },
          { service: "worker", env: "API_KEY" }
        ]
      })
    ]);
    expect(envValuesOf(input.data.sdl, "API_KEY")).toEqual([expect.stringMatching(/^(ac-secret:\/\/\w+)?$/), expect.stringMatching(/^(ac-secret:\/\/\w+)?$/)]);
  });

  it("saves the values the author asks the deployer for", async () => {
    const { createTemplate } = setup({ intent: NEW_INTENT });

    fireEvent.click(screen.getByRole("button", { name: "Ask for MODEL" }));
    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    const dialog = within(screen.getByRole("dialog", { name: "Save template" }));
    expect(dialog.getByText("Model, API key")).toBeInTheDocument();
    expect(dialog.getByText("LOG_LEVEL")).toBeInTheDocument();
    fireEvent.change(dialog.getByRole("textbox", { name: "Title" }), { target: { value: "Support chat" } });
    await act(() => fireEvent.click(dialog.getByRole("button", { name: "Save template" })));

    expect(createTemplate.mock.calls[0][0].data.askedValues.map((value: TemplateAskedValue) => value.key)).toEqual(["MODEL", "API_KEY"]);
  });

  it("counts the values asked to the deployer in the header", () => {
    setup({ intent: NEW_INTENT });

    expect(screen.getByText("1 value")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ask for MODEL" }));

    expect(screen.getByText("2 values")).toBeInTheDocument();
    expect(screen.getByText("1 service · 1 vCPU · 2 GiB")).toBeInTheDocument();
  });

  it("prefills the title from the deployment name", () => {
    setup({ intent: { ...NEW_INTENT, sourceDseq: "1234" }, initialName: "support-bot" });

    expect(screen.getByText(/as a template\. Bids and pricing are hidden\./)).toHaveTextContent("Saving support-bot as a template.");
    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    const dialog = within(screen.getByRole("dialog", { name: "Save template" }));

    expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("support-bot");
    expect(dialog.getByText("From the deployment name")).toBeInTheDocument();
    expect(dialog.getByText("1 service from support-bot")).toBeInTheDocument();
  });

  it("starts the dialog from a suggested title and summary while naming the deployment it is saved from", async () => {
    const { createTemplate, rerenderWithoutSuggestion } = setup({
      intent: { ...NEW_INTENT, sourceDseq: "1234" },
      initialName: "support-bot",
      suggestedTitle: "Support chat",
      suggestedSummary: "Chat through one key."
    });
    rerenderWithoutSuggestion();

    expect(screen.getByText(/as a template\. Bids and pricing are hidden\./)).toHaveTextContent("Saving support-bot as a template.");
    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    const dialog = within(screen.getByRole("dialog", { name: "Save template" }));
    expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("Support chat");
    expect(dialog.queryByText("From the deployment name")).not.toBeInTheDocument();
    expect(dialog.getByRole("textbox", { name: /Summary/ })).toHaveValue("Chat through one key.");
    await act(() => fireEvent.click(dialog.getByRole("button", { name: "Save template" })));

    expect(createTemplate.mock.calls[0][0].data).toMatchObject({ title: "Support chat", summary: "Chat through one key." });
  });

  it("recaps the plain values that look like keys in the save dialog", () => {
    setup({ intent: NEW_INTENT, sdl: SDL.replace("LOG_LEVEL=info", "OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwx") });

    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    const dialog = within(screen.getByRole("dialog", { name: "Save template" }));

    expect(dialog.getByText("1 value looks like a key and will be saved as is")).toBeInTheDocument();
    expect(dialog.getAllByText("OPENAI_API_KEY")).not.toHaveLength(0);
  });

  it("files the new template in the chosen project", () => {
    const { project } = setup({ intent: NEW_INTENT });

    fireEvent.click(screen.getByRole("button", { name: "Save template" }));

    expect(screen.getByText(`Saved as Private in ${project.name}. Make it available to your organization from the template page.`)).toBeInTheDocument();
  });

  it("links back to the deployment the template is saved from", () => {
    setup({ intent: { ...NEW_INTENT, sourceDseq: "1234" }, initialName: "support-bot" });

    expect(screen.getByRole("link", { name: "Back to deployment" })).toHaveAttribute("href", "/deployments/1234");
  });

  it("names the source deployment by its dseq when the draft has no name", () => {
    setup({ intent: { ...NEW_INTENT, sourceDseq: "1234" } });

    expect(screen.getByText(/as a template\. Bids and pricing are hidden\./)).toHaveTextContent("Saving deployment 1234 as a template.");
  });

  it("restarts the dialog's title from the name in the editor", () => {
    const { ConfigureEditor } = setup({ intent: { ...NEW_INTENT, sourceDseq: "1234" }, initialName: "support-bot" });

    act(() => ConfigureEditor.mock.lastCall?.[0].onDeploymentNameChange("support-chat"));
    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    const dialog = within(screen.getByRole("dialog", { name: "Save template" }));

    expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("support-chat");
    expect(dialog.queryByText("From the deployment name")).not.toBeInTheDocument();
  });

  it("shows the name field only for a new template", () => {
    const creating = setup({ intent: NEW_INTENT });
    expect(creating.ConfigureEditor.mock.lastCall?.[0].showsNameField).toBe(true);
    cleanup();

    const editing = setup({ template: { version: 4 } });

    expect(editing.ConfigureEditor.mock.lastCall?.[0].showsNameField).toBe(false);
  });

  it("saves a new version from the current one in edit mode", async () => {
    const { createVersion, createTemplate, draft, router, allowLeaving } = setup({ template: { version: 4 } });

    await saveAChangedVersion();

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(createTemplate).not.toHaveBeenCalled();
    expect(createVersion).toHaveBeenCalledWith({
      id: "tpl-9",
      data: { sdl: expect.stringContaining("API_KEY=ac-secret://API_KEY"), askedValues: expect.any(Array), baseVersion: 4 }
    });
    expect(draft.clear).toHaveBeenCalled();
    expect(allowLeaving).toHaveBeenCalled();
    expect(router.push).toHaveBeenCalledWith("/template/tpl-9?tab=versions");
  });

  it("holds a new version that is the same as the version it started from", () => {
    setup({ template: { version: 4 } });
    const saveVersion = screen.getByRole("button", { name: "Save new version" });
    expect(saveVersion).toBeDisabled();

    changeTheConfiguration();
    expect(saveVersion).toBeEnabled();

    fireEvent.change(screen.getByRole("textbox", { name: "web LOG_LEVEL" }), { target: { value: "info" } });
    expect(saveVersion).toBeDisabled();
  });

  it("lets a new version be saved once only its asked values changed", () => {
    setup({ template: { version: 4 } });

    fireEvent.click(screen.getByRole("button", { name: "Ask for MODEL" }));

    expect(screen.getByRole("button", { name: "Save new version" })).toBeEnabled();
  });

  it("compares a restored draft with the version it started from", () => {
    setup({ template: { version: 4 }, restoredDraft: { sdl: SDL.replace("LOG_LEVEL=info", "LOG_LEVEL=debug"), startingSdl: SDL } });
    expect(screen.getByRole("button", { name: "Save new version" })).toBeEnabled();
    cleanup();

    setup({ template: { version: 4 }, restoredDraft: { sdl: SDL, startingSdl: SDL } });
    expect(screen.getByRole("button", { name: "Save new version" })).toBeDisabled();
  });

  it("restores the template's asked values in edit mode", async () => {
    const { createVersion } = setup({ template: { version: 4, askedValues: [structuredClone(MODEL_ASKED)] } });

    expect(screen.getByText("2 values")).toBeInTheDocument();
    await saveAChangedVersion();

    const { askedValues } = createVersion.mock.calls[0][0].data;
    expect(askedValues).toContainEqual(MODEL_ASKED);
  });

  it("shows the conflict toast when a newer version exists", async () => {
    const { enqueueSnackbar, router } = setup({ template: { version: 4 }, saveError: new ApiError(409, { message: "Conflict" }, "POST → 409") });

    await saveAChangedVersion();

    expect(router.push).not.toHaveBeenCalled();
    render(enqueueSnackbar.mock.calls[0][0] as ReactElement);
    expect(screen.getByText("Someone saved a newer version of this template")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open template" })).toHaveAttribute("href", "/template/tpl-9");
  });

  it("shows why the api refused the template", async () => {
    const refusal = new ApiError(
      400,
      { code: "template_invalid", message: "The template is invalid", data: { issues: ['Env "API_KEY" in service "web" holds a secret value'] } },
      "POST → 400"
    );
    const { enqueueSnackbar, router } = setup({ intent: NEW_INTENT, saveError: refusal });

    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    const dialog = within(screen.getByRole("dialog", { name: "Save template" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Title" }), { target: { value: "Support chat" } });
    await act(() => fireEvent.click(dialog.getByRole("button", { name: "Save template" })));

    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Save template" })).toBeInTheDocument();
    render(enqueueSnackbar.mock.calls[0][0] as ReactElement);
    expect(screen.getByText("Couldn't save the template")).toBeInTheDocument();
    expect(screen.getByText('Env "API_KEY" in service "web" holds a secret value')).toBeInTheDocument();
  });

  it("tells the editor a version that failed the publish checks is saved but not live, and stays on the page", async () => {
    const { router, draft, allowLeaving } = setup({ template: { version: 4 }, savedVersion: FAILED_VERSION });

    await saveAChangedVersion();

    const dialog = within(screen.getByRole("dialog", { name: "v5 is saved, but it isn't live" }));
    expect(dialog.getByText(/so people keep deploying v4\./)).toBeInTheDocument();
    expect(dialog.getByText("webui uses open-webui:latest. Pick a version tag.")).toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalled();
    expect(draft.clear).not.toHaveBeenCalled();
    expect(allowLeaving).not.toHaveBeenCalled();
  });

  it("lets the editor fix a failed version and save again from the same base version", async () => {
    const { createVersion } = setup({ template: { version: 4 }, savedVersion: FAILED_VERSION });

    await saveAChangedVersion();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await act(() => fireEvent.click(screen.getByRole("button", { name: "Save new version" })));

    expect(createVersion).toHaveBeenCalledTimes(2);
    expect(createVersion).toHaveBeenLastCalledWith({ id: "tpl-9", data: expect.objectContaining({ baseVersion: 4 }) });
    expect(screen.getByRole("dialog", { name: "v5 is saved, but it isn't live" })).toBeInTheDocument();
  });

  it("opens the versions of the template from a failed version", async () => {
    const { router, draft, allowLeaving } = setup({ template: { version: 4 }, savedVersion: FAILED_VERSION });

    await saveAChangedVersion();
    fireEvent.click(screen.getByRole("button", { name: "View versions" }));

    expect(router.push).toHaveBeenCalledWith("/template/tpl-9?tab=versions");
    expect(draft.clear).toHaveBeenCalled();
    expect(allowLeaving).toHaveBeenCalled();
  });

  it("tells the editor a held version is saved and waits for staff, with the reasons, and stays on the page", async () => {
    const { router, draft, allowLeaving } = setup({ template: { version: 4 }, savedVersion: HELD_VERSION });

    await saveAChangedVersion();

    const dialog = within(screen.getByRole("dialog", { name: "v5 is saved and waiting for review" }));
    expect(dialog.getByText(/Until then v4 stays the current version, the one people deploy./)).toBeInTheDocument();
    expect(dialog.getByText("web now runs ghcr.io/acme/web:2.0, an image from a repository this template did not use before.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: /isn't live/ })).not.toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalled();
    expect(draft.clear).not.toHaveBeenCalled();
    expect(allowLeaving).not.toHaveBeenCalled();
  });

  it("closes the held notice on Keep editing and keeps the draft", async () => {
    const { draft, router } = setup({ template: { version: 4 }, savedVersion: HELD_VERSION });

    await saveAChangedVersion();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(draft.clear).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("opens the versions of the template from a held version", async () => {
    const { router, draft, allowLeaving } = setup({ template: { version: 4 }, savedVersion: HELD_VERSION });

    await saveAChangedVersion();
    fireEvent.click(screen.getByRole("button", { name: "View versions" }));

    expect(router.push).toHaveBeenCalledWith("/template/tpl-9?tab=versions");
    expect(draft.clear).toHaveBeenCalled();
    expect(allowLeaving).toHaveBeenCalled();
  });

  it("leaves for the place a failed check is fixed, with the draft cleared like any other way out", async () => {
    const { router, draft, allowLeaving } = setup({
      template: { version: 4 },
      savedVersion: {
        status: "failed_checks",
        checkResults: {
          ranAt: "2026-11-18T18:00:00.000Z",
          checks: [{ key: "text_within_limits", status: "failed", issues: [{ message: "The README is too long.", field: "readme" }] }]
        }
      }
    });

    await saveAChangedVersion();
    fireEvent.click(screen.getByRole("button", { name: "Edit README" }));

    expect(router.push).toHaveBeenCalledWith("/template/tpl-9?tab=readme");
    expect(draft.clear).toHaveBeenCalled();
    expect(allowLeaving).toHaveBeenCalled();
  });

  it("shows no failed checks before anything was saved", () => {
    setup({ template: { version: 4 }, savedVersion: FAILED_VERSION });

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows the server's wording when a new version runs into a rate limit", async () => {
    const { enqueueSnackbar, router } = setup({ template: { version: 4 }, saveError: RATE_LIMIT_REFUSAL });

    await saveAChangedVersion();

    expect(router.push).not.toHaveBeenCalled();
    render(enqueueSnackbar.mock.calls[0][0] as ReactElement);
    expect(screen.getByText("Couldn't save the template")).toBeInTheDocument();
    expect(screen.getByText(RATE_LIMIT_MESSAGE)).toBeInTheDocument();
  });

  it("shows the server's wording when a new template runs into a rate limit", async () => {
    const { enqueueSnackbar, router } = setup({ intent: NEW_INTENT, saveError: RATE_LIMIT_REFUSAL });

    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    const dialog = within(screen.getByRole("dialog", { name: "Save template" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Title" }), { target: { value: "Support chat" } });
    await act(() => fireEvent.click(dialog.getByRole("button", { name: "Save template" })));

    expect(router.push).not.toHaveBeenCalled();
    render(enqueueSnackbar.mock.calls[0][0] as ReactElement);
    expect(screen.getByText(RATE_LIMIT_MESSAGE)).toBeInTheDocument();
  });

  it.each([
    [
      "was removed",
      new ApiError(410, { code: "template_removed", data: { title: "Open WebUI" } }, "POST → 410"),
      "The template you forked was removed, so a copy of it can't be saved."
    ],
    [
      "can no longer be opened",
      new ApiError(404, { code: "template_copy_source_not_found", message: "The template to copy was not found" }, "POST → 404"),
      "You can no longer open the template you forked, so a copy of it can't be saved."
    ]
  ])("says the forked template %s when the copy is refused for it, and stays on the page", async (_, saveError, message) => {
    const { enqueueSnackbar, router } = setup({ intent: { ...NEW_INTENT, copyFromTemplateId: "tpl-source", copyFromVersion: 2 }, saveError });

    await saveANewTemplate();

    expect(router.push).not.toHaveBeenCalled();
    render(enqueueSnackbar.mock.calls[0][0] as ReactElement);
    expect(screen.getByText("Couldn't save the template")).toBeInTheDocument();
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it("shows the server's wording when a new version finds the organization keeps all the versions it may", async () => {
    const { enqueueSnackbar, router } = setup({ template: { version: 4 }, saveError: QUOTA_REFUSAL });

    await saveAChangedVersion();

    expect(router.push).not.toHaveBeenCalled();
    render(enqueueSnackbar.mock.calls[0][0] as ReactElement);
    expect(screen.getByText("Couldn't save the template")).toBeInTheDocument();
    expect(screen.getByText(QUOTA_MESSAGE)).toBeInTheDocument();
  });

  it("shows the server's wording when a new template finds the organization keeps all the templates it may", async () => {
    const { enqueueSnackbar, router } = setup({ intent: NEW_INTENT, saveError: QUOTA_REFUSAL });

    await saveANewTemplate();

    expect(router.push).not.toHaveBeenCalled();
    render(enqueueSnackbar.mock.calls[0][0] as ReactElement);
    expect(screen.getByText(QUOTA_MESSAGE)).toBeInTheDocument();
  });

  it("shows the server's wording when a fork runs into a rate limit", async () => {
    const { enqueueSnackbar } = setup({ intent: { ...NEW_INTENT, copyFromTemplateId: "tpl-source", copyFromVersion: 2 }, saveError: RATE_LIMIT_REFUSAL });

    await saveANewTemplate();

    render(enqueueSnackbar.mock.calls[0][0] as ReactElement);
    expect(screen.getByText(RATE_LIMIT_MESSAGE)).toBeInTheDocument();
  });

  it.each([
    ["a template that copies nothing", NEW_INTENT],
    ["a fork", { ...NEW_INTENT, copyFromTemplateId: "tpl-source", copyFromVersion: 2 }]
  ])("does not blame a forked template when %s is refused for a project that is gone", async (_, intent) => {
    const { enqueueSnackbar } = setup({ intent, saveError: new ApiError(404, { message: "Project not found" }, "POST → 404") });

    await saveANewTemplate();

    render(enqueueSnackbar.mock.calls[0][0] as ReactElement);
    expect(screen.getByText("Try again in a moment.")).toBeInTheDocument();
    expect(screen.queryByText(/template you forked/)).not.toBeInTheDocument();
  });

  it("asks to try again when the save fails for another reason", async () => {
    const { enqueueSnackbar } = setup({ template: { version: 4 }, saveError: new Error("network down") });

    await saveAChangedVersion();

    render(enqueueSnackbar.mock.calls[0][0] as ReactElement);
    expect(screen.getByText("Couldn't save the template")).toBeInTheDocument();
    expect(screen.getByText("Try again in a moment.")).toBeInTheDocument();
  });

  it("shows every configure card, import and export", () => {
    const { ConfigureEditor, SdlImportExport, ResetConfigurationButton, SdlPreviewPane } = setup({ intent: NEW_INTENT });

    expect(ConfigureEditor.mock.lastCall?.[0]).toMatchObject({ title: "Template" });
    expect(SdlImportExport.mock.lastCall?.[0]).toMatchObject({
      variant: "toolbar",
      canImport: true,
      sdl: expect.stringContaining("image: ghcr.io/berriai/litellm")
    });
    expect(ResetConfigurationButton).toHaveBeenCalled();
    expect(SdlPreviewPane.mock.lastCall?.[0]).toMatchObject({
      isOpen: true,
      sdl: expect.stringContaining("image: ghcr.io/berriai/litellm"),
      footer: "Values asked to the deployer are filled in at deploy. Secret values are never written into a template."
    });
  });

  it("asks before leaving once the configuration changed", () => {
    const { useConfirmLeave } = setup({ intent: NEW_INTENT });

    expect(useConfirmLeave).toHaveBeenLastCalledWith(false, "Leave without saving? Your changes to this template will be lost.");
    fireEvent.change(screen.getByRole("textbox", { name: "web LOG_LEVEL" }), { target: { value: "debug" } });

    expect(useConfirmLeave).toHaveBeenLastCalledWith(true, "Leave without saving? Your changes to this template will be lost.");
  });

  it("asks before leaving once an asked value changed", () => {
    const { useConfirmLeave } = setup({ intent: NEW_INTENT });

    fireEvent.click(screen.getByRole("button", { name: "Ask for MODEL" }));

    expect(useConfirmLeave).toHaveBeenLastCalledWith(true, expect.any(String));
  });

  it("keeps the working SDL in the draft", () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { draft } = setup({ intent: NEW_INTENT, initialName: "support-bot" });

    act(() => vi.advanceTimersByTime(300));

    expect(draft.save).toHaveBeenLastCalledWith(
      expect.stringContaining("image: ghcr.io/berriai/litellm"),
      "support-bot",
      undefined,
      expect.stringContaining("API_KEY=ac-secret://API_KEY"),
      {}
    );
  });

  it("keeps a plain value of a key that is a secret in another service out of the draft's starting SDL", () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { draft } = setup({ intent: NEW_INTENT, sdl: SHARED_KEY_SDL });

    act(() => vi.advanceTimersByTime(300));

    const startingSdl = draft.save.mock.lastCall?.[3];
    expect(startingSdl).toContain("image: ghcr.io/berriai/litellm");
    expect(startingSdl).not.toContain("sk-plain-shared-value");
  });

  it("replaces the configuration with an imported SDL", () => {
    const { SdlImportExport, SdlImportChangesBanner } = setup({ intent: NEW_INTENT });
    const importState = SdlImportExport.mock.lastCall?.[0].onImport;

    act(() =>
      importState?.({
        ...importDeploymentState(SDL.replace("image: ghcr.io/berriai/litellm:main-v1.52.0", "image: nginx:1.27")),
        changes: ["Pricing was dropped"]
      })
    );

    expect(SdlImportExport.mock.lastCall?.[0]).toMatchObject({ sdl: expect.stringContaining("image: nginx:1.27") });
    expect(SdlImportChangesBanner.mock.lastCall?.[0]).toMatchObject({ changes: ["Pricing was dropped"] });
  });

  it("resets to the configuration it started from", () => {
    const { SdlImportExport, ResetConfigurationButton } = setup({ intent: NEW_INTENT });
    fireEvent.change(screen.getByRole("textbox", { name: "web LOG_LEVEL" }), { target: { value: "debug" } });
    expect(SdlImportExport.mock.lastCall?.[0]).toMatchObject({ sdl: expect.stringContaining("LOG_LEVEL=debug") });

    act(() => ResetConfigurationButton.mock.lastCall?.[0].onReset());

    expect(SdlImportExport.mock.lastCall?.[0]).toMatchObject({ sdl: expect.stringContaining("LOG_LEVEL=info") });
  });

  it("saves a new template without a project when none needs choosing", async () => {
    const { createTemplate } = setup({ intent: NEW_INTENT, hasNoProject: true });

    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    const dialog = within(screen.getByRole("dialog", { name: "Save template" }));
    expect(dialog.getByText("Saved as Private. Make it available to your organization from the template page.")).toBeInTheDocument();
    fireEvent.change(dialog.getByRole("textbox", { name: "Title" }), { target: { value: "Support chat" } });
    await act(() => fireEvent.click(dialog.getByRole("button", { name: "Save template" })));

    expect(createTemplate.mock.calls[0][0].data.projectId).toBeUndefined();
  });

  it("goes back to the configuration from the save dialog", () => {
    setup({ intent: NEW_INTENT });

    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to configuration" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("credits no deployment without a source deployment", () => {
    setup({ intent: NEW_INTENT, initialName: "support-bot" });

    expect(screen.queryByText(/Bids and pricing are hidden/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    const dialog = within(screen.getByRole("dialog", { name: "Save template" }));
    expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("support-bot");
    expect(dialog.queryByText("From the deployment name")).not.toBeInTheDocument();
    expect(dialog.getByText("1 service")).toBeInTheDocument();
  });

  it("saves against the pinned base version after a newer one arrives mid-edit", async () => {
    const { createVersion, showNewerVersion } = setup({ template: { version: 4 } });

    showNewerVersion(5);
    await saveAChangedVersion();

    expect(createVersion.mock.calls[0][0].data.baseVersion).toBe(4);
  });

  it("leaves no draft behind after a successful save", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { draft } = setup({ template: { version: 4 } });

    fireEvent.change(screen.getByRole("textbox", { name: "web LOG_LEVEL" }), { target: { value: "debug" } });
    await saveAChangedVersion();
    act(() => vi.advanceTimersByTime(2000));

    expect(draft.clear).toHaveBeenCalledTimes(1);
    expect(draft.save).not.toHaveBeenCalled();
  });

  it("asks before leaving again when the page does not change after a save", async () => {
    const { askBeforeLeaving, allowLeaving } = setup({ template: { version: 4 }, pushFailure: "refused" });

    await saveAChangedVersion();

    expect(allowLeaving).toHaveBeenCalled();
    expect(askBeforeLeaving).toHaveBeenCalled();
  });

  it("asks before leaving again when the navigation after a save fails", async () => {
    const { askBeforeLeaving } = setup({ template: { version: 4 }, pushFailure: "rejects" });

    await saveAChangedVersion();

    expect(askBeforeLeaving).toHaveBeenCalled();
  });

  it("keeps asking after a successful navigation", async () => {
    const { askBeforeLeaving } = setup({ template: { version: 4 } });

    await saveAChangedVersion();

    expect(askBeforeLeaving).not.toHaveBeenCalled();
  });

  it("counts a restored draft in edit mode as unsaved", () => {
    const { useConfirmLeave } = setup({ template: { version: 4 }, restoredDraft: { sdl: SDL, startingSdl: SDL } });

    expect(useConfirmLeave).toHaveBeenLastCalledWith(true, expect.any(String));
  });

  it("does not count an untouched restored draft of a new template as changed", () => {
    const { useConfirmLeave } = setup({ intent: NEW_INTENT, restoredDraft: { sdl: SDL, startingSdl: SDL } });

    expect(useConfirmLeave).toHaveBeenLastCalledWith(false, expect.any(String));
  });

  it("refuses a new template with a secret the deployer cannot be asked for", () => {
    setup({ intent: NEW_INTENT, sdl: SDL.replace("API_KEY=ac-secret://API_KEY", "api-key=ac-secret://API_KEY") });

    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    const dialog = within(screen.getByRole("dialog", { name: "Save template" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Title" }), { target: { value: "Support chat" } });

    expect(dialog.getByRole("alert")).toHaveTextContent(
      "Rename api-key in web: a secret's key can only use letters, digits and underscores, can't start with a digit and is at most 64 characters."
    );
    expect(dialog.getByRole("button", { name: "Save template" })).toBeDisabled();
  });

  it("refuses a new version with a secret the deployer cannot be asked for", () => {
    const { createVersion } = setup({ template: { version: 4 }, sdl: SDL.replace("API_KEY=ac-secret://API_KEY", "api-key=ac-secret://API_KEY") });

    changeTheConfiguration();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Rename api-key in web: a secret's key can only use letters, digits and underscores, can't start with a digit and is at most 64 characters."
    );
    expect(screen.getByRole("button", { name: "Save new version" })).toBeDisabled();
    expect(createVersion).not.toHaveBeenCalled();
  });

  it("lets a new version with only askable secrets be saved", () => {
    setup({ template: { version: 4 } });

    changeTheConfiguration();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save new version" })).toBeEnabled();
  });

  it("shows the project chip only for a new template", () => {
    const creating = setup({ intent: NEW_INTENT });
    expect(creating.ConfigureDeployTargetChip).toHaveBeenCalled();
    cleanup();

    const editing = setup({ template: { version: 4 } });

    expect(editing.ConfigureDeployTargetChip).not.toHaveBeenCalled();
  });

  it("holds the save while a new template is being saved", () => {
    setup({ intent: NEW_INTENT, pendingSave: "template" });

    expect(screen.getByRole("button", { name: /Save template/ })).toBeDisabled();
  });

  it("holds the save while a new version is being saved", () => {
    setup({ template: { version: 4 }, pendingSave: "version" });

    expect(screen.getByRole("button", { name: /Save new version/ })).toBeDisabled();
  });

  it("keeps the editor out of reach while a new version is being saved", () => {
    setup({ template: { version: 4 }, pendingSave: "version" });

    expect(screen.getByTestId("template-editor").parentElement).toHaveProperty("inert", true);
  });

  it("leaves the editor open while nothing is being saved", () => {
    setup({ template: { version: 4 } });

    expect(screen.getByTestId("template-editor").parentElement).toHaveProperty("inert", false);
  });

  it("holds the save while two services share a name", () => {
    setup({ intent: NEW_INTENT, sdl: SHARED_KEY_SDL });
    expect(screen.getByRole("button", { name: "Save template" })).toBeEnabled();

    fireEvent.change(screen.getByRole("textbox", { name: "worker service name" }), { target: { value: "web" } });

    expect(screen.getByRole("button", { name: "Save template" })).toBeDisabled();
  });

  it("holds a new version while two services share a name", () => {
    setup({ template: { version: 4 }, sdl: SHARED_KEY_SDL });
    changeTheConfiguration();
    expect(screen.getByRole("button", { name: "Save new version" })).toBeEnabled();

    fireEvent.change(screen.getByRole("textbox", { name: "worker service name" }), { target: { value: "web" } });

    expect(screen.getByRole("button", { name: "Save new version" })).toBeDisabled();
  });

  it("saves the first version of a template that has none", async () => {
    const { createVersion } = setup({ template: { version: null } });

    await saveAChangedVersion();

    expect(createVersion.mock.calls[0][0].data.baseVersion).toBeUndefined();
  });

  it("shows a refused version's reason rather than the conflict", async () => {
    const refusal = new ApiError(400, { code: "template_invalid", message: "Invalid", data: { issues: ['Variable "MODEL" is declared twice'] } }, "POST → 400");
    const { enqueueSnackbar } = setup({ template: { version: 4 }, saveError: refusal });

    await saveAChangedVersion();

    expect(enqueueSnackbar).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ variant: "error" }));
    render(enqueueSnackbar.mock.calls[0][0] as ReactElement);
    expect(screen.getByText('Variable "MODEL" is declared twice')).toBeInTheDocument();
    expect(screen.queryByText("Someone saved a newer version of this template")).not.toBeInTheDocument();
  });

  it("dismisses the conflict toast when its template is opened", async () => {
    const { enqueueSnackbar, closeSnackbar } = setup({ template: { version: 4 }, saveError: new ApiError(409, { message: "Conflict" }, "POST → 409") });

    await saveAChangedVersion();

    expect(enqueueSnackbar).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ variant: "warning" }));
    render(enqueueSnackbar.mock.calls[0][0] as ReactElement);
    const stayOnPage = (event: MouseEvent) => event.preventDefault();
    window.addEventListener("click", stayOnPage);
    onTestFinished(() => window.removeEventListener("click", stayOnPage));
    fireEvent.click(screen.getByRole("link", { name: "Open template" }));
    expect(closeSnackbar).toHaveBeenCalledWith("toast-key");
  });

  it("closes and reopens the SDL preview", () => {
    const { SdlPreviewPane } = setup({ intent: NEW_INTENT });

    act(() => SdlPreviewPane.mock.lastCall?.[0].onClose());
    expect(SdlPreviewPane.mock.lastCall?.[0].isOpen).toBe(false);

    act(() => SdlPreviewPane.mock.lastCall?.[0].onOpen());
    expect(SdlPreviewPane.mock.lastCall?.[0].isOpen).toBe(true);
  });

  it("dismisses the import changes", () => {
    const { SdlImportExport, SdlImportChangesBanner } = setup({ intent: NEW_INTENT });
    expect(SdlImportChangesBanner).not.toHaveBeenCalled();

    act(() => SdlImportExport.mock.lastCall?.[0].onImport({ ...importDeploymentState(SDL), changes: ["Pricing was dropped"] }));
    act(() => SdlImportChangesBanner.mock.lastCall?.[0].onDismiss());
    const rendersBeforeEdit = SdlImportChangesBanner.mock.calls.length;
    fireEvent.change(screen.getByRole("textbox", { name: "web LOG_LEVEL" }), { target: { value: "debug" } });

    expect(SdlImportChangesBanner).toHaveBeenCalledTimes(rendersBeforeEdit);
  });

  it("puts an imported SDL's values in the editor", () => {
    const { SdlImportExport } = setup({ intent: NEW_INTENT });

    act(() => SdlImportExport.mock.lastCall?.[0].onImport(importDeploymentState(SDL.replace("LOG_LEVEL=info", "LOG_LEVEL=warn"))));

    expect(screen.getByRole("textbox", { name: "web LOG_LEVEL" })).toHaveValue("warn");
  });

  it("resets a restored draft to the configuration its session started from", () => {
    const { SdlImportExport, ResetConfigurationButton } = setup({
      intent: NEW_INTENT,
      restoredDraft: { sdl: SDL.replace("LOG_LEVEL=info", "LOG_LEVEL=debug"), startingSdl: SDL.replace("LOG_LEVEL=info", "LOG_LEVEL=trace") }
    });
    expect(SdlImportExport.mock.lastCall?.[0].sdl).toContain("LOG_LEVEL=debug");

    act(() => ResetConfigurationButton.mock.lastCall?.[0].onReset());

    expect(SdlImportExport.mock.lastCall?.[0].sdl).toContain("LOG_LEVEL=trace");
  });

  it("keeps a blank template in the draft without a name or starting SDL", () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { draft, SdlPreviewPane } = setup({ intent: NEW_INTENT, hasNoInitialSdl: true });

    act(() => vi.advanceTimersByTime(300));

    expect(draft.save).toHaveBeenLastCalledWith(expect.stringContaining('version: "2.0"'), "", undefined, undefined, {});
    expect(SdlPreviewPane.mock.lastCall?.[0].sdl).toContain('version: "2.0"');
  });

  it("previews the SDL once typing settles", () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { SdlPreviewPane } = setup({ intent: NEW_INTENT });
    fireEvent.change(screen.getByRole("textbox", { name: "web LOG_LEVEL" }), { target: { value: "debug" } });
    expect(SdlPreviewPane.mock.lastCall?.[0].sdl).toContain("LOG_LEVEL=info");

    act(() => vi.advanceTimersByTime(300));

    expect(SdlPreviewPane.mock.lastCall?.[0].sdl).toContain("LOG_LEVEL=debug");
  });

  async function saveANewTemplate() {
    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    const dialog = within(screen.getByRole("dialog", { name: "Save template" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Title" }), { target: { value: "Support chat" } });
    await act(() => fireEvent.click(dialog.getByRole("button", { name: "Save template" })));
  }

  function setup(input: {
    intent?: DeploymentIntent;
    initialName?: string;
    suggestedTitle?: string;
    suggestedSummary?: string;
    template?: { version: number | null; askedValues?: TemplateAskedValue[] };
    saveError?: unknown;
    savedVersion?: Partial<TemplateVersionDetail>;
    hasNoInitialSdl?: boolean;
    restoredDraft?: { sdl: string; startingSdl: string };
    hasNoProject?: boolean;
    pendingSave?: "template" | "version";
    sdl?: string;
    pushFailure?: "refused" | "rejects";
  }) {
    const template: MarketplaceTemplate | undefined = input.template
      ? buildMarketplaceTemplate({
          id: "tpl-9",
          title: "Support chat",
          canEdit: true,
          currentVersion:
            input.template.version === null
              ? null
              : buildTemplateVersion({
                  templateId: "tpl-9",
                  version: input.template.version,
                  sdl: input.sdl ?? SDL,
                  askedValues: input.template.askedValues ?? []
                })
        })
      : undefined;
    const intent: DeploymentIntent = input.intent ?? {
      ...NEW_INTENT,
      templateMode: "edit",
      userTemplateId: "tpl-9",
      ...(input.template?.version ? { baseVersion: input.template.version } : {})
    };
    const project = buildProject({ name: "support-tools" });
    const createTemplate = vi.fn(async (_input: { data: Record<string, any> }) => {
      if (input.saveError) throw input.saveError;
      return { data: buildMarketplaceTemplate({ id: "tpl-created" }) };
    });
    const createVersion = vi.fn(async (_input: { id: string; data: Record<string, any> }) => {
      if (input.saveError) throw input.saveError;
      return { data: buildTemplateVersion({ templateId: "tpl-9", version: (input.template?.version ?? 0) + 1, ...input.savedVersion }) };
    });
    const createTemplateMutation = mock<ReturnType<typeof DEPENDENCIES.useCreateTemplateMutation>>({
      mutateAsync: createTemplate as never,
      isPending: input.pendingSave === "template"
    });
    const createVersionMutation = mock<ReturnType<typeof DEPENDENCIES.useCreateTemplateVersionMutation>>({
      mutateAsync: createVersion as never,
      isPending: input.pendingSave === "version"
    });
    const draft = mock<ReturnType<typeof DEPENDENCIES.useConfigureDraft>>({
      draftId: "draft-1",
      isLoading: false,
      persistedSdl: input.restoredDraft?.sdl,
      persistedStartingSdl: input.restoredDraft?.startingSdl,
      persistedPlacementRegions: undefined
    });
    const router = mock<ReturnType<typeof DEPENDENCIES.useRouter>>({
      push: vi.fn(async () => {
        if (input.pushFailure === "rejects") throw new Error("Route cancelled");
        return input.pushFailure !== "refused";
      })
    });
    const enqueueSnackbar = vi.fn<(message: ReactNode, options?: Record<string, unknown>) => string>(() => "toast-key");
    const closeSnackbar = vi.fn();
    const snackbar = mock<ReturnType<typeof DEPENDENCIES.useSnackbar>>({ enqueueSnackbar, closeSnackbar });
    const deployTarget = mock<DeployTarget>({ project: input.hasNoProject ? undefined : project });
    const ConfigureDeployTargetChip = vi.fn<typeof DEPENDENCIES.ConfigureDeployTargetChip>(() => null);
    const allowLeaving = vi.fn();
    const askBeforeLeaving = vi.fn();
    const useConfirmLeave = vi.fn<typeof DEPENDENCIES.useConfirmLeave>(() => ({ allowLeaving, askBeforeLeaving }));
    const ConfigureEditor = vi.fn<typeof DEPENDENCIES.ConfigureEditor>(EditorMock);
    const SdlImportExport = vi.fn<typeof DEPENDENCIES.SdlImportExport>(() => null);
    const ResetConfigurationButton = vi.fn<typeof DEPENDENCIES.ResetConfigurationButton>(() => null);
    const SdlPreviewPane = vi.fn<typeof DEPENDENCIES.SdlPreviewPane>(() => null);
    const SdlImportChangesBanner = vi.fn<typeof DEPENDENCIES.SdlImportChangesBanner>(() => null);

    const dependencies = MockComponents(DEPENDENCIES, {
      Layout: (({ children }: { children: ReactNode }) => <>{children}</>) as typeof DEPENDENCIES.Layout,
      ConfigureTemplateHeader: DEPENDENCIES.ConfigureTemplateHeader,
      SaveTemplateDialog: DEPENDENCIES.SaveTemplateDialog,
      FailedChecksDialog: DEPENDENCIES.FailedChecksDialog,
      HeldVersionDialog: DEPENDENCIES.HeldVersionDialog,
      Snackbar: DEPENDENCIES.Snackbar,
      ConfigureEditor,
      SdlImportExport,
      ResetConfigurationButton,
      SdlPreviewPane,
      SdlImportChangesBanner,
      ConfigureDeployTargetChip,
      useConfigureDraft: () => draft,
      useConfigureDeployTarget: () => deployTarget,
      useCreateTemplateMutation: () => createTemplateMutation,
      useCreateTemplateVersionMutation: () => createVersionMutation,
      useRouter: () => router,
      useSnackbar: () => snackbar,
      useConfirmLeave
    });

    const renderForm = (shownTemplate: MarketplaceTemplate | undefined, suggestion = { title: input.suggestedTitle, summary: input.suggestedSummary }) => (
      <ConfigureTemplateForm
        intent={intent}
        suggestedTitle={suggestion.title}
        suggestedSummary={suggestion.summary}
        initialSdl={input.restoredDraft?.sdl ?? (input.hasNoInitialSdl ? undefined : (template?.currentVersion?.sdl ?? input.sdl ?? SDL))}
        initialName={input.initialName ?? template?.title}
        template={shownTemplate}
        askedValues={template?.currentVersion?.askedValues ?? []}
        dependencies={dependencies}
      />
    );
    const view = render(renderForm(template));
    const rerenderWithoutSuggestion = () => view.rerender(renderForm(template, { title: undefined, summary: undefined }));
    const showNewerVersion = (version: number) =>
      view.rerender(renderForm(template && { ...template, currentVersion: buildTemplateVersion({ templateId: "tpl-9", version, sdl: SDL }) }));

    return {
      createTemplate,
      createVersion,
      draft,
      router,
      enqueueSnackbar,
      closeSnackbar,
      ConfigureDeployTargetChip,
      allowLeaving,
      askBeforeLeaving,
      showNewerVersion,
      rerenderWithoutSuggestion,
      project,
      useConfirmLeave,
      ConfigureEditor,
      SdlImportExport,
      ResetConfigurationButton,
      SdlPreviewPane,
      SdlImportChangesBanner
    };
  }

  function changeTheConfiguration() {
    fireEvent.change(screen.getByRole("textbox", { name: "web LOG_LEVEL" }), { target: { value: "debug" } });
  }

  async function saveAChangedVersion() {
    changeTheConfiguration();
    await act(() => fireEvent.click(screen.getByRole("button", { name: "Save new version" })));
  }

  function envValuesOf(sdl: string, key: string): string[] {
    const document = yaml.load(sdl) as { services: Record<string, { env?: string[] }> };
    return Object.values(document.services).flatMap(service =>
      (service.env ?? []).filter(entry => entry.startsWith(`${key}=`)).map(entry => entry.slice(key.length + 1))
    );
  }

  function EditorMock({ toolbar }: { toolbar: ReactNode }) {
    const { register, watch } = useFormContext<SdlBuilderFormValuesType>();
    const templateMode = useTemplateMode();
    const services = watch("services");

    return (
      <div data-testid="template-editor">
        {toolbar}
        {services.map((service, serviceIndex) => (
          <input key={service.id} aria-label={`${service.title} service name`} {...register(`services.${serviceIndex}.title`)} />
        ))}
        {services.map((service, serviceIndex) =>
          (service.env ?? []).map((variable, envIndex) => (
            <div key={variable.id}>
              <input aria-label={`${service.title} ${variable.key}`} {...register(`services.${serviceIndex}.env.${envIndex}.value`)} />
              <button type="button" onClick={() => templateMode?.setAsked(variable.key, true)}>
                Ask for {variable.key}
              </button>
            </div>
          ))
        )}
      </div>
    );
  }
});
