import { ApiError } from "@akashnetwork/openapi-sdk";
import type { ReadonlyURLSearchParams } from "next/navigation";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AppConfiguration } from "../ConfigureApp/ConfigureApp";
import type { DEPENDENCIES } from "./ImportAppPage";
import { ImportAppPage } from "./ImportAppPage";

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildApp, buildAppBuild, buildRepositoryPreview } from "@tests/seeders/app";

const PREVIEW = buildRepositoryPreview({ repository: "acme/web", suggestedName: "web" });
const CONFIGURATION: AppConfiguration = { name: "web", branch: "main", port: 3000, cpu: 1, memory: "1Gi", storage: "2Gi", env: { LOG_LEVEL: "info" } };

describe(ImportAppPage.name, () => {
  it("opens on the repository step under New deployment", () => {
    const { Layout, RepositorySource, ConfigureApp } = setup({});

    expect(screen.getByRole("heading", { level: 1, name: "Deploy a Git repository" })).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "New deployment" })).toHaveAttribute(
      "href",
      "/new-deployment"
    );
    expect(Layout.mock.lastCall?.[0]).toMatchObject({ background: "dots", disableContainer: true });
    expect(RepositorySource.mock.lastCall?.[0].readingRepository).toBeUndefined();
    expect(RepositorySource.mock.lastCall?.[0].error).toBeUndefined();
    expect(ConfigureApp).not.toHaveBeenCalled();
  });

  it("leads back to New deployment in the project the page was opened from", () => {
    const { RepositorySource } = setup({ searchParams: "projectId=project-1" });

    expect(screen.getByRole("link", { name: "New deployment" })).toHaveAttribute("href", "/new-deployment?projectId=project-1");
    expect(RepositorySource.mock.lastCall?.[0].projectId).toBe("project-1");
  });

  it("reads the chosen repository, showing which one is being read, then asks to configure it", async () => {
    const { user, previewRepository, RepositorySource, ConfigureApp } = setup({});
    let finishReading: (response: Awaited<ReturnType<typeof previewRepository>>) => void = () => undefined;
    previewRepository.mockReturnValue(new Promise(resolve => (finishReading = resolve)));

    await user.click(screen.getByRole("button", { name: "choose private" }));

    expect(previewRepository).toHaveBeenCalledWith({ data: { repository: "https://github.com/acme/web", githubInstallationId: "inst-1" } });
    expect(RepositorySource.mock.lastCall?.[0].readingRepository).toBe("https://github.com/acme/web");

    finishReading({ data: PREVIEW });

    await waitFor(() => expect(ConfigureApp).toHaveBeenCalled());
    expect(ConfigureApp.mock.lastCall?.[0]).toMatchObject({ preview: PREVIEW, isDeploying: false });
    expect(ConfigureApp.mock.lastCall?.[0].error).toBeUndefined();
    expect(screen.queryByRole("button", { name: "choose private" })).not.toBeInTheDocument();
  });

  it("stays on the repository step when the repository cannot be read", async () => {
    const { user, previewRepository, RepositorySource, ConfigureApp } = setup({});
    previewRepository.mockRejectedValue(new Error("offline"));

    await user.click(screen.getByRole("button", { name: "choose private" }));

    await waitFor(() => expect(RepositorySource.mock.lastCall?.[0].readingRepository).toBeUndefined());
    expect(previewRepository).toHaveBeenCalledOnce();
    expect(ConfigureApp).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "choose private" })).toBeInTheDocument();
  });

  it("passes on the reason the API gives for not reading a repository", () => {
    const { RepositorySource } = setup({
      previewError: new ApiError(404, { message: "Repository acme/web was not found." }, "POST /v1/app-repositories/preview")
    });

    expect(RepositorySource.mock.lastCall?.[0].error).toBe("Repository acme/web was not found.");
  });

  it.each([
    new ApiError(403, { message: "GitHub refused to let Console read this repository." }, "POST /v1/app-repositories/preview → 403"),
    new ApiError(429, { message: "GitHub is limiting requests right now." }, "POST /v1/app-repositories/preview → 429"),
    new ApiError(503, { message: "GitHub could not be read right now (it answered with status 500)." }, "POST /v1/app-repositories/preview → 503")
  ])("passes on the reason the API gives when GitHub does not serve the repository: %s", previewError => {
    const { RepositorySource } = setup({ previewError });

    expect(RepositorySource.mock.lastCall?.[0].error).toBe((previewError.body as { message: string }).message);
  });

  it.each([
    new Error("offline"),
    new ApiError(500, { message: "Internal server error" }, "POST /v1/app-repositories/preview → 500"),
    new ApiError(404, { message: "" }, "POST /v1/app-repositories/preview → 404"),
    new ApiError(502, "<!DOCTYPE html><title>502 Bad gateway</title>", "POST /v1/app-repositories/preview → 502")
  ])("explains a repository that could not be read when the API gives no reason: %s", previewError => {
    const { RepositorySource } = setup({ previewError });

    expect(RepositorySource.mock.lastCall?.[0].error).toBe("Couldn't read this repository right now. Try again in a moment.");
  });

  it("creates the App from the configuration and the repository Console read, then opens its first deployment", async () => {
    const { user, createApp, push } = setup({ createdApp: buildApp({ id: "app-1", latestBuild: buildAppBuild({ id: "build-1" }) }) });

    await user.click(screen.getByRole("button", { name: "choose private" }));
    await user.click(await screen.findByRole("button", { name: "deploy" }));

    expect(createApp).toHaveBeenCalledWith({ data: { ...CONFIGURATION, projectId: undefined, repository: "acme/web", githubInstallationId: "inst-1" } });
    expect(createApp.mock.lastCall?.[0].data.projectId).toBeUndefined();
    await waitFor(() => expect(push).toHaveBeenCalledWith("/apps/app-1/deployments/build-1"));
  });

  it("creates the App in the project the page was opened from", async () => {
    const { user, createApp } = setup({ searchParams: "projectId=project-1" });

    await user.click(screen.getByRole("button", { name: "choose private" }));
    await user.click(await screen.findByRole("button", { name: "deploy" }));

    expect(createApp).toHaveBeenCalledWith({ data: { ...CONFIGURATION, projectId: "project-1", repository: "acme/web", githubInstallationId: "inst-1" } });
  });

  it("creates the App outside any project before the search params are ready", async () => {
    const { user, createApp } = setup({ searchParams: null });

    await user.click(screen.getByRole("button", { name: "choose private" }));
    await user.click(await screen.findByRole("button", { name: "deploy" }));

    expect(createApp.mock.lastCall?.[0].data.projectId).toBeUndefined();
    expect(screen.getByRole("link", { name: "New deployment" })).toHaveAttribute("href", "/new-deployment");
  });

  it("creates an App from a public repository without a GitHub account", async () => {
    const { user, previewRepository, createApp } = setup({});

    await user.click(screen.getByRole("button", { name: "choose public" }));
    await user.click(await screen.findByRole("button", { name: "deploy" }));

    expect(previewRepository).toHaveBeenCalledWith({ data: { repository: "acme/site" } });
    expect(createApp).toHaveBeenCalledWith({ data: { ...CONFIGURATION, projectId: undefined, repository: "acme/web", githubInstallationId: undefined } });
  });

  it("opens the App itself when it has no deployment yet", async () => {
    const { user, push } = setup({ createdApp: buildApp({ id: "app-1", latestBuild: null }) });

    await user.click(screen.getByRole("button", { name: "choose private" }));
    await user.click(await screen.findByRole("button", { name: "deploy" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/apps/app-1"));
  });

  it("stays on the configuration step when the App cannot be created", async () => {
    const { user, createApp, push } = setup({});
    createApp.mockRejectedValue(new Error("offline"));

    await user.click(screen.getByRole("button", { name: "choose private" }));
    await user.click(await screen.findByRole("button", { name: "deploy" }));

    await waitFor(() => expect(createApp).toHaveBeenCalledOnce());
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "deploy" })).toBeInTheDocument();
  });

  it("tells the configuration while the App is being created", async () => {
    const { user, ConfigureApp } = setup({ isCreating: true });

    await user.click(screen.getByRole("button", { name: "choose private" }));

    await waitFor(() => expect(ConfigureApp).toHaveBeenCalled());
    expect(ConfigureApp.mock.lastCall?.[0].isDeploying).toBe(true);
  });

  it("passes on the reason the API gives for not deploying", async () => {
    const { user, ConfigureApp } = setup({ createError: new ApiError(402, { message: "Add funds to deploy." }, "POST /v1/apps") });

    await user.click(screen.getByRole("button", { name: "choose private" }));

    await waitFor(() => expect(ConfigureApp).toHaveBeenCalled());
    expect(ConfigureApp.mock.lastCall?.[0]).toMatchObject({ isDeploying: false, error: "Add funds to deploy." });
  });

  it.each([new Error("offline"), new ApiError(500, { message: "Internal server error" }, "POST /v1/apps → 500")])(
    "explains a deployment that did not start when the API gives no reason: %s",
    async createError => {
      const { user, ConfigureApp } = setup({ createError });

      await user.click(screen.getByRole("button", { name: "choose private" }));

      await waitFor(() => expect(ConfigureApp).toHaveBeenCalled());
      expect(ConfigureApp.mock.lastCall?.[0].error).toBe("Couldn't start the deployment. Try again in a moment.");
    }
  );

  it("goes back to the repository step", async () => {
    const { user } = setup({});

    await user.click(screen.getByRole("button", { name: "choose private" }));
    await user.click(await screen.findByRole("button", { name: "back" }));

    expect(screen.getByRole("button", { name: "choose private" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "deploy" })).not.toBeInTheDocument();
  });

  function setup(input: {
    createdApp?: ReturnType<typeof buildApp>;
    previewError?: Error;
    createError?: Error;
    isCreating?: boolean;
    searchParams?: string | null;
  }) {
    const push = vi.fn();
    const searchParams = (input.searchParams === null ? null : new URLSearchParams(input.searchParams ?? "")) as ReadonlyURLSearchParams;
    const previewRepository = vi.fn<ReturnType<typeof DEPENDENCIES.usePreviewAppRepositoryMutation>["mutateAsync"]>().mockResolvedValue({ data: PREVIEW });
    const createApp = vi
      .fn<ReturnType<typeof DEPENDENCIES.useCreateAppMutation>["mutateAsync"]>()
      .mockResolvedValue({ data: input.createdApp ?? buildApp({ id: "app-1" }) });
    const Layout = vi.fn<typeof DEPENDENCIES.Layout>(({ children }) => <>{children}</>);
    const RepositorySource = vi.fn<typeof DEPENDENCIES.RepositorySource>(({ onChoose }) => (
      <>
        <button type="button" onClick={() => onChoose({ repository: "https://github.com/acme/web", githubInstallationId: "inst-1" })}>
          choose private
        </button>
        <button type="button" onClick={() => onChoose({ repository: "acme/site" })}>
          choose public
        </button>
      </>
    ));
    const ConfigureApp = vi.fn<typeof DEPENDENCIES.ConfigureApp>(({ onDeploy, onBack }) => (
      <>
        <button type="button" onClick={() => onDeploy(CONFIGURATION)}>
          deploy
        </button>
        <button type="button" onClick={onBack}>
          back
        </button>
      </>
    ));
    const dependencies: typeof DEPENDENCIES = {
      Layout,
      RepositorySource,
      ConfigureApp,
      useRouter: () => mock<ReturnType<typeof DEPENDENCIES.useRouter>>({ push }),
      useSearchParams: () => searchParams,
      usePreviewAppRepositoryMutation: () =>
        mock<ReturnType<typeof DEPENDENCIES.usePreviewAppRepositoryMutation>>(
          input.previewError
            ? { mutateAsync: previewRepository, isError: true, error: input.previewError }
            : { mutateAsync: previewRepository, isError: false, error: null }
        ),
      useCreateAppMutation: () =>
        mock<ReturnType<typeof DEPENDENCIES.useCreateAppMutation>>(
          input.createError
            ? { mutateAsync: createApp, isPending: false, isError: true, error: input.createError }
            : { mutateAsync: createApp, isPending: input.isCreating ?? false, isError: false, error: null }
        )
    };

    render(<ImportAppPage dependencies={dependencies} />);

    return { user: userEvent.setup(), push, previewRepository, createApp, Layout, RepositorySource, ConfigureApp };
  }
});
