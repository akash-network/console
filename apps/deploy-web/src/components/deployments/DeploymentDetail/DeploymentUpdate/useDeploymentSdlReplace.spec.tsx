import { mock, mockDeep } from "@akashnetwork/dev-config/test/mock";
import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it, vi } from "bun:test";

import type { AppDIContainer } from "@src/context/ServicesProvider/ServicesProvider";
import { DEPENDENCIES, useDeploymentSdlReplace } from "./useDeploymentSdlReplace";

import { act, render, screen, waitFor } from "@testing-library/react";
import { buildWallet } from "@tests/seeders/wallet";
import { MockComponents } from "@tests/unit/mocks";
import { setupQuery } from "@tests/unit/query-client";

const DSEQ = "4321";
const RECORDED_VERSION = "cmVjb3JkZWQ=";
const LOADED_SDL = `
version: "2.0"
services:
  web:
    image: nginx:1.25
    env:
      - MODE=dev
      - API_TOKEN=ac-secret://API_TOKEN
  worker:
    image: nginx:1.25
    env:
      - API_TOKEN=ac-secret://API_TOKEN
      - QUEUE_PASSWORD=ac-secret://QUEUE_PASSWORD
      - BARE
`;
const EDITED_SDL = LOADED_SDL.replace("MODE=dev", "MODE=production");
const RESOURCES_CHANGED = new ApiError(
  422,
  { message: "The network cannot change a running deployment's compute resources", code: "deployment_resources_changed" },
  "PUT → 422"
);
const MISSING_VALUE = new ApiError(400, { message: 'Invalid SDL: no value supplied for SDL Reference "ac-secret://NEW_TOKEN"' }, "PUT → 400");
const UNREADABLE_REFUSAL = new ApiError(400, {}, "PUT → 400");
const DEFINITION_CHANGED = new ApiError(409, { message: "The deployment moved on", code: "deployment_definition_changed" }, "PUT → 409");
const PROVIDER_BEHIND = new ApiError(409, { message: "The provider has not picked it up yet", code: "provider_manifest_version_stale" }, "PUT → 409");
const OUT_OF_CREDITS = new ApiError(402, { message: "Insufficient balance: add credits to update this deployment" }, "PUT → 402");
const SERVER_FAILURE = new ApiError(500, { message: "Deployment could not be read, please retry" }, "PUT → 500");
const SILENT_SERVER_FAILURE = new ApiError(502, {}, "PUT → 502");

describe(useDeploymentSdlReplace.name, () => {
  it("replaces the definition with the edited sdl, guarded on the version it was loaded at", async () => {
    const { result, replaceMutate } = setup();

    await act(() => result.current.replace(EDITED_SDL));

    expect(replaceMutate).toHaveBeenCalledWith({
      dseq: DSEQ,
      async: "true",
      data: { sdl: EDITED_SDL, secretEnv: [], ifManifestVersion: RECORDED_VERSION }
    });
  });

  it("keeps a secret variable secret when its reference is edited to a value", async () => {
    const { result, replaceMutate } = setup();

    await act(() => result.current.replace(LOADED_SDL.replaceAll("API_TOKEN=ac-secret://API_TOKEN", "API_TOKEN=rotated")));

    expect(replaceMutate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ secretEnv: ["API_TOKEN"] }) }));
  });

  it("names a secret variable once when several services edit its reference to a value", async () => {
    const { result, replaceMutate } = setup();

    await act(() =>
      result.current.replace(
        LOADED_SDL.replaceAll("API_TOKEN=ac-secret://API_TOKEN", "API_TOKEN=rotated").replace("QUEUE_PASSWORD=ac-secret://QUEUE_PASSWORD", "QUEUE_PASSWORD=x")
      )
    );

    expect(replaceMutate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ secretEnv: ["API_TOKEN", "QUEUE_PASSWORD"] }) }));
  });

  it("names no secret variable the edited sdl no longer sets", async () => {
    const { result, replaceMutate } = setup();

    await act(() => result.current.replace(LOADED_SDL.replace("      - QUEUE_PASSWORD=ac-secret://QUEUE_PASSWORD\n", "")));

    expect(replaceMutate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ secretEnv: [] }) }));
  });

  it("names no secret variable the edited sdl renamed", async () => {
    const { result, replaceMutate } = setup();

    await act(() => result.current.replace(LOADED_SDL.replaceAll("API_TOKEN=ac-secret://API_TOKEN", "API_KEY=plain")));

    expect(replaceMutate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ secretEnv: [] }) }));
  });

  it("leaves a variable readable in a service where its name held no secret", async () => {
    const { result, replaceMutate } = setup();

    await act(() => result.current.replace(LOADED_SDL.replace("      - MODE=dev\n", "      - MODE=dev\n      - QUEUE_PASSWORD=plain\n")));

    expect(replaceMutate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ secretEnv: [] }) }));
  });

  it("names no secret variables when no sdl was loaded", async () => {
    const { result, replaceMutate } = setup({ loadedSdl: undefined });

    await act(() => result.current.replace(EDITED_SDL));

    expect(replaceMutate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ secretEnv: [] }) }));
  });

  it("reports replacing until the api answers", async () => {
    const { result } = setup({ outcome: "pending" });

    act(() => void result.current.replace(EDITED_SDL));

    await waitFor(() => expect(result.current.isReplacing).toBe(true));
  });

  describe("when the api applies the sdl at once", () => {
    it("confirms, counts, reloads the definition and tells the tab", async () => {
      const { result, enqueueSnackbar, analyticsService, refetchBalances, queryClient, api, onReplaced } = setup();

      await act(() => result.current.replace(EDITED_SDL));

      expect(enqueueSnackbar).toHaveBeenCalledWith(snackbarTitled("Deployment updated"), expect.objectContaining({ variant: "success" }));
      expect(analyticsService.track).toHaveBeenCalledWith("successful_tx", { category: "transactions", label: "Successful transaction" });
      expect(analyticsService.track).toHaveBeenCalledWith("update_deployment", { category: "deployments", label: "Update deployment from SDL" });
      expect(refetchBalances).toHaveBeenCalled();
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: api.v1.getDeployment.getKey({ dseq: DSEQ }) });
      expect(onReplaced).toHaveBeenCalled();
      expect(result.current.isReplacing).toBe(false);
    });

    it("marks the update outcome as handled", async () => {
      const { result, forgetEarlierOutcomes, markOutcomeHandled } = setup();

      await act(() => result.current.replace(EDITED_SDL));

      expect(forgetEarlierOutcomes).toHaveBeenCalledWith("deployment_update", DSEQ);
      expect(markOutcomeHandled).toHaveBeenCalledWith("deployment_update", DSEQ, "succeeded");
    });
  });

  describe("when the api applies the sdl in the background", () => {
    it("refreshes the activity feed and tells the tab, leaving the announcement to the activity host", async () => {
      const { result, queryClient, enqueueSnackbar, markOutcomeHandled, analyticsService, onReplaced } = setup({ outcome: "accepted" });

      await act(() => result.current.replace(EDITED_SDL));

      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["listActivities"] });
      expect(enqueueSnackbar).not.toHaveBeenCalled();
      expect(markOutcomeHandled).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalledWith("successful_tx", expect.anything());
      expect(analyticsService.track).toHaveBeenCalledWith("update_deployment", { category: "deployments", label: "Update deployment from SDL" });
      expect(onReplaced).toHaveBeenCalled();
    });
  });

  describe("when the api refuses the sdl", () => {
    it("hands the refusal back for the editor to show, leaving the editor open", async () => {
      const { result, enqueueSnackbar, onReplaced, analyticsService, refetchBalances } = setup({ outcome: RESOURCES_CHANGED });

      await act(() => result.current.replace(EDITED_SDL));

      expect(result.current.refusal).toBe("The network cannot change a running deployment's compute resources");
      expect(result.current.isReplacing).toBe(false);
      expect(refetchBalances).toHaveBeenCalled();
      expect(enqueueSnackbar).not.toHaveBeenCalled();
      expect(onReplaced).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalledWith("failed_tx", expect.anything());
    });

    it("marks the update outcome as failed", async () => {
      const { result, markOutcomeHandled } = setup({ outcome: MISSING_VALUE });

      await act(() => result.current.replace(EDITED_SDL));

      expect(markOutcomeHandled).toHaveBeenCalledWith("deployment_update", DSEQ, "failed");
    });

    it("says the sdl was refused when the api gave no reason", async () => {
      const { result } = setup({ outcome: UNREADABLE_REFUSAL });

      await act(() => result.current.replace(EDITED_SDL));

      expect(result.current.refusal).toBe("The SDL was refused. Check it and try again.");
    });

    it("drops the refusal when asked", async () => {
      const { result } = setup({ outcome: MISSING_VALUE });
      await act(() => result.current.replace(EDITED_SDL));

      act(() => result.current.clearRefusal());

      expect(result.current.refusal).toBeNull();
    });

    it("clears the last refusal once the sdl is applied again", async () => {
      const { result } = setup({ outcomes: [MISSING_VALUE, "success"] });
      await act(() => result.current.replace(EDITED_SDL));

      await act(() => result.current.replace(EDITED_SDL));

      expect(result.current.refusal).toBeNull();
    });
  });

  describe("when the deployment was updated elsewhere since the sdl was loaded", () => {
    it("reloads the definition and says so in the editor", async () => {
      const { result, queryClient, api, onReplaced, refetchBalances } = setup({ outcome: DEFINITION_CHANGED });

      await act(() => result.current.replace(EDITED_SDL));

      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: api.v1.getDeployment.getKey({ dseq: DSEQ }) });
      expect(result.current.refusal).toBe(
        "This deployment was updated elsewhere since this SDL was loaded, so nothing was changed. Copy your edits, then close and reopen the editor to start from the current SDL."
      );
      expect(onReplaced).not.toHaveBeenCalled();
      expect(refetchBalances).not.toHaveBeenCalled();
    });
  });

  describe("when the provider has yet to apply the recorded sdl", () => {
    it("warns, reloads the definition and tells the tab", async () => {
      const { result, enqueueSnackbar, queryClient, onReplaced, refetchBalances } = setup({ outcome: PROVIDER_BEHIND });

      await act(() => result.current.replace(EDITED_SDL));

      expect(enqueueSnackbar).toHaveBeenCalledWith(
        expect.objectContaining({
          props: expect.objectContaining({
            title: `Update to deployment ${DSEQ} not applied yet`,
            subTitle: "The provider has not picked it up yet",
            iconVariant: "warning"
          })
        }),
        { variant: "warning", autoHideDuration: null }
      );
      expect(queryClient.invalidateQueries).toHaveBeenCalled();
      expect(onReplaced).toHaveBeenCalled();
      expect(result.current.refusal).toBeNull();
      expect(refetchBalances).toHaveBeenCalled();
    });

    it("falls back to its own words when the api gave none", async () => {
      const { result, enqueueSnackbar } = setup({ outcome: new ApiError(409, { code: "provider_manifest_version_stale" }, "PUT → 409") });

      await act(() => result.current.replace(EDITED_SDL));

      expect(enqueueSnackbar).toHaveBeenCalledWith(
        expect.objectContaining({
          props: expect.objectContaining({
            subTitle: "Your update was accepted, but the provider has not picked it up yet. Wait a minute and try again."
          })
        }),
        expect.anything()
      );
    });
  });

  describe("when the account is out of credits", () => {
    it("offers to add credits inside the editor, leaving the editor open", async () => {
      const { result, enqueueSnackbar, refetchBalances, onReplaced, dependencies } = setup({ outcome: OUT_OF_CREDITS });

      await act(() => result.current.replace(EDITED_SDL));
      render(<>{result.current.refusal}</>);

      expect(screen.getByText("Insufficient balance")).toBeInTheDocument();
      expect(dependencies.AddCreditsSnackbarContent.mock.calls[0][0]).toEqual({
        message: "add credits to update this deployment",
        context: "deployment_sdl_editor"
      });
      expect(enqueueSnackbar).not.toHaveBeenCalled();
      expect(onReplaced).not.toHaveBeenCalled();
      expect(refetchBalances).toHaveBeenCalled();
    });
  });

  describe("when the update fails for any other reason", () => {
    it("keeps the failure on screen and counts it", async () => {
      const { result, enqueueSnackbar, analyticsService, onReplaced, refetchBalances } = setup({ outcome: SERVER_FAILURE });

      await act(() => result.current.replace(EDITED_SDL));

      expect(enqueueSnackbar).toHaveBeenCalledWith(
        expect.objectContaining({
          props: expect.objectContaining({ title: "Error", subTitle: "Deployment could not be read, please retry", iconVariant: "error" })
        }),
        { variant: "error", autoHideDuration: null }
      );
      expect(analyticsService.track).toHaveBeenCalledWith("failed_tx", { category: "transactions", label: "Failed transaction" });
      expect(onReplaced).not.toHaveBeenCalled();
      expect(result.current.isReplacing).toBe(false);
      expect(refetchBalances).toHaveBeenCalled();
    });

    it("falls back to its own words when the api gave none", async () => {
      const { result, enqueueSnackbar } = setup({ outcome: SILENT_SERVER_FAILURE });

      await act(() => result.current.replace(EDITED_SDL));

      expect(enqueueSnackbar).toHaveBeenCalledWith(
        expect.objectContaining({ props: expect.objectContaining({ subTitle: "Something went wrong while updating the deployment. Please try again." }) }),
        expect.anything()
      );
    });
  });

  function snackbarTitled(title: string) {
    return expect.objectContaining({ props: expect.objectContaining({ title }) });
  }

  function setup(
    input: {
      outcome?: ApiError | "success" | "accepted" | "pending";
      outcomes?: Array<ApiError | "success" | "accepted" | "pending">;
      loadedSdl?: string;
    } = {}
  ) {
    const outcomes = [...(input.outcomes ?? [input.outcome ?? "success"])];
    const replaceMutate = vi.fn((_variables: unknown) => {
      const outcome = outcomes.length > 1 ? outcomes.shift() : outcomes[0];
      if (outcome === "pending") return new Promise(() => undefined);
      if (outcome === "success") return Promise.resolve({ data: { manifestVersion: "bmV3" } });
      if (outcome === "accepted") return Promise.resolve({ data: { activityId: "4b0b8a63-3f4c-4f36-9a51-0d0e2b8f6c11", manifestVersion: "c2F2ZWQ=" } });
      return Promise.reject(outcome);
    });

    const api = mockDeep<AppDIContainer["api"]>();
    api.v1.getDeployment.getKey.mockImplementation(request => ["getDeployment", request?.dseq ?? ""]);
    api.v1.listActivities.getKey.mockReturnValue(["listActivities"]);
    api.v1.updateDeploymentDefinition.useMutation.mockReturnValue(
      mock<ReturnType<typeof api.v1.updateDeploymentDefinition.useMutation>>({ mutateAsync: replaceMutate as never })
    );
    const analyticsService = mock<AppDIContainer["analyticsService"]>();

    const enqueueSnackbar = vi.fn().mockReturnValue("snackbar-key");
    const queryClient = mock<ReturnType<typeof DEPENDENCIES.useQueryClient>>();
    queryClient.invalidateQueries.mockResolvedValue(undefined);
    const refetchBalances = vi.fn();
    const onReplaced = vi.fn();
    const markOutcomeHandled = vi.fn();
    const forgetEarlierOutcomes = vi.fn();
    const dependencies = MockComponents(DEPENDENCIES, {
      useMarkActivityOutcomes: () => mock<ReturnType<typeof DEPENDENCIES.useMarkActivityOutcomes>>({ forgetEarlierOutcomes, markOutcomeHandled }),
      useWallet: () => buildWallet({ address: "akash1owner" }),
      useBalances: () => mock<ReturnType<typeof DEPENDENCIES.useBalances>>({ refetch: refetchBalances as never }),
      useSnackbar: () => mock<ReturnType<typeof DEPENDENCIES.useSnackbar>>({ enqueueSnackbar }),
      useQueryClient: () => queryClient
    });
    const loadedSdl = "loadedSdl" in input ? input.loadedSdl : LOADED_SDL;

    const { result } = setupQuery(() => useDeploymentSdlReplace({ dseq: DSEQ, loadedSdl, manifestVersion: RECORDED_VERSION, onReplaced }, dependencies), {
      services: { api: () => api, analyticsService: () => analyticsService }
    });

    return {
      result,
      api,
      replaceMutate,
      enqueueSnackbar,
      dependencies,
      queryClient,
      refetchBalances,
      analyticsService,
      onReplaced,
      markOutcomeHandled,
      forgetEarlierOutcomes
    };
  }
});
