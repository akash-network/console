import { mock, mockDeep } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";
import { createStore, Provider as JotaiStoreProvider } from "jotai";

import { MAX_DEPLOYMENT_NAME_LENGTH } from "@src/config/deploy.config";
import type { AppDIContainer } from "@src/context/ServicesProvider/ServicesProvider";
import type { DeploymentNameBackfillService } from "@src/services/deployment-name-backfill/deployment-name-backfill.service";
import type { DeploymentStorageService } from "@src/services/deployment-storage/deployment-storage.service";
import { settingsIdAtom } from "@src/store/settingsStore";
import type { DEPENDENCIES } from "./DeploymentNameModal";
import { DeploymentNameModal } from "./DeploymentNameModal";

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestContainerProvider } from "@tests/unit/TestContainerProvider";

const OWNER = "akash1owner";

describe("DeploymentNameModal", () => {
  it("renames the deployment through the api, so the name outlives this browser", async () => {
    const { patchMutate } = setup({ resolvedName: "old-name" });

    await rename("my-app");

    expect(patchMutate).toHaveBeenCalledWith({ dseq: "12345", data: { name: "my-app" } }, expect.any(Object));
  });

  it("refreshes what the api holds for the deployment, so the detail page stops showing the old name", async () => {
    const { queryClient, api } = setup({});

    await rename("my-app");

    await waitFor(() => expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: api.v1.getDeployment.getKey({ dseq: "12345" }) }));
  });

  it("refreshes the names every list shows, so the renamed row updates there too", async () => {
    const { queryClient, api } = setup({});

    await rename("my-app");

    await waitFor(() => expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: api.v1.listDeploymentNames.getKey() }));
  });

  it("refreshes every page of deployments the api has answered with, so the renamed row updates there too", async () => {
    const { queryClient, api } = setup({});

    await rename("my-app");

    await waitFor(() => expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: api.v1.listDeployments.getKey() }));
  });

  it("refreshes the organization's activity, so the rename shows up in Recent Activity", async () => {
    const { queryClient, api } = setup({});

    await rename("my-app");

    await waitFor(() => expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: api.v1.listOrganizationActivities.getKey() }));
  });

  it("records nothing in this browser, because the api is now where the name lives", async () => {
    const { deploymentLocalStorage, onSaved } = setup({});

    await rename("my-app");

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(deploymentLocalStorage.update).not.toHaveBeenCalled();
  });

  it("reports the rename as saved once the api accepted it", async () => {
    const { onSaved, enqueueSnackbar } = setup({});

    await rename("my-app");

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("12345"));
    expect(enqueueSnackbar).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ variant: "success" }));
  });

  it("reports the deployment it renamed, not the one the dialog has since moved on to", async () => {
    let renameOptions: { onSuccess?: () => void } | undefined;
    const patchMutate = vi.fn((_variables, options) => {
      renameOptions = options;
    });
    const { onSaved, showDeployment } = setup({ dseq: "12345", resolvedName: "first-deployment", patchMutate });
    await rename("renamed-first");
    showDeployment({ dseq: "67890", resolvedName: "second-deployment" });

    act(() => renameOptions?.onSuccess?.());

    expect(onSaved).toHaveBeenCalledExactlyOnceWith("12345");
  });

  it("opens on the name the api holds, not only the one this browser recorded", async () => {
    setup({ resolvedName: "named-elsewhere" });

    await waitFor(() => expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("named-elsewhere"));
  });

  it("caps the field at the length the api accepts", () => {
    setup({});

    expect(screen.getByRole("textbox", { name: "Name" })).toHaveAttribute("maxlength", String(MAX_DEPLOYMENT_NAME_LENGTH));
  });

  it("holds a typed-in over-long name to the length the api accepts, so the rename cannot fail on it", async () => {
    const { patchMutate } = setup({ resolvedName: "old-name" });

    await rename("a".repeat(MAX_DEPLOYMENT_NAME_LENGTH + 10));

    expect(patchMutate).toHaveBeenCalledWith({ dseq: "12345", data: { name: "a".repeat(MAX_DEPLOYMENT_NAME_LENGTH) } }, expect.any(Object));
  });

  it("refuses an over-long name that reached the field without passing its own cap", async () => {
    const { patchMutate } = setup({ resolvedName: "old-name" });

    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "a".repeat(MAX_DEPLOYMENT_NAME_LENGTH + 1) } });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(patchMutate).not.toHaveBeenCalled();
  });

  it("ignores a second save while the first is still in flight, so the older name cannot land last", async () => {
    const { patchMutate } = setup({ resolvedName: "old-name", isPending: true });

    await rename("my-app");

    expect(patchMutate).not.toHaveBeenCalled();
  });

  it.each(["", "   "])("refuses a name of %p, which the api rejects rather than reading as unnamed", async typed => {
    const { patchMutate, deploymentLocalStorage, onSaved } = setup({ resolvedName: "old-name" });

    await rename(typed);

    expect(patchMutate).not.toHaveBeenCalled();
    expect(deploymentLocalStorage.update).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("keeps the dialog open and reports a failed rename instead of claiming success", async () => {
    const patchMutate = vi.fn((_variables, options) => options?.onError?.(new Error("nope")));
    const { onSaved, deploymentLocalStorage, enqueueSnackbar } = setup({ patchMutate });

    await rename("my-app");

    await waitFor(() => expect(enqueueSnackbar).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ variant: "error" })));
    expect(onSaved).not.toHaveBeenCalled();
    expect(deploymentLocalStorage.update).not.toHaveBeenCalled();
  });

  it("opens on the name of the deployment it was reopened for, not the one typed for another", async () => {
    const { showDeployment } = setup({ dseq: "12345", resolvedName: "first-deployment" });
    await type("typed-for-the-first");

    showDeployment({ dseq: "67890", resolvedName: "second-deployment" });

    await waitFor(() => expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("second-deployment"));
  });

  it("renames the deployment it was reopened for with that deployment's own name", async () => {
    const { showDeployment, patchMutate } = setup({ dseq: "12345", resolvedName: "first-deployment" });
    await type("typed-for-the-first");

    showDeployment({ dseq: "67890", resolvedName: "second-deployment" });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(patchMutate).toHaveBeenCalledWith({ dseq: "67890", data: { name: "second-deployment" } }, expect.any(Object));
  });

  it("opens on the deployment's own name once an edit was abandoned by closing the dialog", async () => {
    const { showDeployment } = setup({ dseq: "12345", resolvedName: "old-name" });
    await type("abandoned");

    showDeployment({ dseq: null, resolvedName: "old-name" });
    showDeployment({ dseq: "12345", resolvedName: "old-name" });

    await waitFor(() => expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("old-name"));
  });

  it("keeps what the user typed when the api's name for the same deployment arrives afterwards", async () => {
    const { showDeployment } = setup({ dseq: "12345" });
    await type("typed-while-loading");

    showDeployment({ dseq: "12345", resolvedName: "named-elsewhere" });

    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("typed-while-loading");
  });

  it("takes the deployment over from the backfill before renaming it", async () => {
    const { preempt, patchMutate } = setup({ resolvedName: "old-name" });

    await rename("my-app");

    expect(preempt).toHaveBeenCalledExactlyOnceWith(OWNER, "12345");
    expect(preempt.mock.invocationCallOrder[0]).toBeLessThan(patchMutate.mock.invocationCallOrder[0]);
  });

  it("holds the rename until a backfill already writing that deployment's name settled, so the older name cannot land last", async () => {
    let releaseBackfill = () => undefined as void;
    const preempt = vi.fn(
      () =>
        new Promise<void>(resolve => {
          releaseBackfill = resolve;
        })
    );
    const { patchMutate } = setup({ resolvedName: "old-name", preempt });

    await rename("my-app");

    expect(patchMutate).not.toHaveBeenCalled();

    await act(async () => releaseBackfill());

    expect(patchMutate).toHaveBeenCalledWith({ dseq: "12345", data: { name: "my-app" } }, expect.any(Object));
  });

  it("ignores a resubmit made while it is still waiting for the backfill, so the rename is sent once", async () => {
    let releaseBackfill = () => undefined as void;
    const heldBackfill = new Promise<void>(resolve => {
      releaseBackfill = resolve;
    });
    const { patchMutate } = setup({ resolvedName: "old-name", preempt: vi.fn(() => heldBackfill) });
    await type("my-app");

    await submitWithEnter();
    await submitWithEnter();
    await act(async () => releaseBackfill());

    expect(patchMutate).toHaveBeenCalledExactlyOnceWith({ dseq: "12345", data: { name: "my-app" } }, expect.any(Object));
  });

  it("keeps saving disabled while it waits for the backfill", async () => {
    const preempt = vi.fn(() => new Promise<void>(() => undefined));
    setup({ resolvedName: "old-name", preempt });

    await rename("my-app");

    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  async function submitWithEnter() {
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "{Enter}");
  }

  async function type(name: string) {
    const field = screen.getByRole("textbox", { name: "Name" });
    await userEvent.clear(field);
    await userEvent.type(field, name);
  }

  async function rename(name: string) {
    const field = screen.getByRole("textbox", { name: "Name" });
    await userEvent.clear(field);
    if (name) await userEvent.type(field, name);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
  }

  function setup(input: {
    dseq?: string | null;
    resolvedName?: string;
    patchMutate?: ReturnType<typeof vi.fn>;
    preempt?: ReturnType<typeof vi.fn>;
    isPending?: boolean;
  }) {
    const dseq = input.dseq === undefined ? "12345" : input.dseq;
    const patchMutate = input.patchMutate ?? vi.fn((_variables, options) => options?.onSuccess?.());
    const preempt = input.preempt ?? vi.fn(() => Promise.resolve());
    const deploymentNameBackfill = mock<DeploymentNameBackfillService>({ preempt: preempt as never });

    const api = mockDeep<AppDIContainer["api"]>();
    api.v1.getDeployment.getKey.mockImplementation(request => ["getDeployment", request?.dseq ?? ""]);
    api.v1.listDeploymentNames.getKey.mockReturnValue(["listDeploymentNames"]);
    api.v1.listDeployments.getKey.mockReturnValue(["listDeployments"]);
    api.v1.listOrganizationActivities.getKey.mockReturnValue(["listOrganizationActivities"]);
    api.v1.patchDeployment.useMutation.mockReturnValue(
      mock<ReturnType<typeof api.v1.patchDeployment.useMutation>>({ mutate: patchMutate as never, isPending: input.isPending ?? false })
    );

    const deploymentLocalStorage = mock<DeploymentStorageService>();
    const queryClient = mock<ReturnType<typeof DEPENDENCIES.useQueryClient>>();
    const enqueueSnackbar = vi.fn();
    const onSaved = vi.fn();
    const onClose = vi.fn();
    let resolvedName = input.resolvedName;
    const dependencies: typeof DEPENDENCIES = {
      useSnackbar: () => ({ enqueueSnackbar, closeSnackbar: vi.fn() }),
      useQueryClient: () => queryClient,
      useResolvedDeploymentName: () => resolvedName
    };

    const store = createStore();
    store.set(settingsIdAtom, OWNER);

    const modalFor = (shownDseq: string | number | null) => (
      <JotaiStoreProvider store={store}>
        <TestContainerProvider
          services={{ api: () => api, deploymentLocalStorage: () => deploymentLocalStorage, deploymentNameBackfill: () => deploymentNameBackfill }}
        >
          <DeploymentNameModal dseq={shownDseq} onClose={onClose} onSaved={onSaved} dependencies={dependencies} />
        </TestContainerProvider>
      </JotaiStoreProvider>
    );
    const { rerender } = render(modalFor(dseq));

    const showDeployment = (shown: { dseq: string | number | null; resolvedName?: string }) => {
      resolvedName = shown.resolvedName;
      rerender(modalFor(shown.dseq));
    };

    return { patchMutate, preempt, deploymentLocalStorage, queryClient, enqueueSnackbar, onSaved, onClose, api, showDeployment };
  }
});
