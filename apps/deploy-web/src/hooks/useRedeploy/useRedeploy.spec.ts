import type { PropsWithChildren } from "react";
import { createElement } from "react";
import { createStore, Provider } from "jotai";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { deployTargetProjectIdAtom } from "@src/store/deployTargetStore";
import { UrlService } from "@src/utils/urlUtils";
import { type DEPENDENCIES, useRedeploy } from "./useRedeploy";

import { renderHook } from "@testing-library/react";

const SECRETS_SDL = 'version: "2.0"\nservices:\n  web:\n    image: nginx\n    env:\n      - "TOKEN=ac-secret://TOKEN"\n';

describe(useRedeploy.name, () => {
  it("mints a draft from the sdl and opens it in the configure flow, carrying the name", () => {
    const { redeploy, push, createConfigureDraft } = setup({ draftId: "draft-1" });

    redeploy({ sdl: "version: '2.0'", name: "my-app" });

    expect(createConfigureDraft).toHaveBeenCalledWith("version: '2.0'", { name: "my-app" });
    expect(push).toHaveBeenCalledWith("/new-deployment/configure?draftId=draft-1");
  });

  it("names the source deployment on the draft when the sdl references secrets, so the new one can inherit their values", () => {
    const { redeploy, createConfigureDraft } = setup();

    redeploy({ sdl: SECRETS_SDL, name: "my-app", sourceDseq: "123" });

    expect(createConfigureDraft).toHaveBeenCalledWith(SECRETS_SDL, { name: "my-app", inheritSecretsFrom: "123" });
  });

  it("names no source when the sdl references no secret, since there is nothing to inherit", () => {
    const { redeploy, createConfigureDraft } = setup();

    redeploy({ sdl: "version: '2.0'", name: "my-app", sourceDseq: "123" });

    expect(createConfigureDraft).toHaveBeenCalledWith("version: '2.0'", { name: "my-app" });
  });

  it("carries the template the source deployment was created from beside its draft", () => {
    const { redeploy, push } = setup({ draftId: "draft-1" });

    redeploy({ sdl: "version: '2.0'", templateId: "akash-network-awesome-akash-comfyui" });

    expect(push).toHaveBeenCalledWith("/new-deployment/configure?templateId=akash-network-awesome-akash-comfyui&draftId=draft-1");
  });

  it("keeps the reservation the page deploys on, so the redeploy doesn't go to the open market", () => {
    const { redeploy, push } = setup({ draftId: "draft-1" });

    redeploy({ sdl: "version: '2.0'", reservationId: "res-1" });

    expect(push).toHaveBeenCalledWith("/new-deployment/configure?draftId=draft-1&reservation=res-1");
  });

  it("opens a blank configure screen and mints no draft when no sdl is available", () => {
    const { redeploy, push, createConfigureDraft } = setup();

    redeploy({});

    expect(createConfigureDraft).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith("/new-deployment/configure");
  });

  it("keeps the reservation on a blank configure screen too", () => {
    const { redeploy, push } = setup();

    redeploy({ reservationId: "res-1" });

    expect(push).toHaveBeenCalledWith("/new-deployment/configure?reservation=res-1");
  });

  it("keeps the reservation the tab deploys on when the page names none", () => {
    const { redeploy, push } = setup({ tabReservationId: "res-tab" });

    redeploy({ sdl: "version: '2.0'" });

    expect(push).toHaveBeenCalledWith("/new-deployment/configure?draftId=draft-id&reservation=res-tab");
  });

  it("prefers the reservation the page names over the tab's", () => {
    const { redeploy, push } = setup({ tabReservationId: "res-tab" });

    redeploy({ reservationId: "res-page" });

    expect(push).toHaveBeenCalledWith("/new-deployment/configure?reservation=res-page");
  });

  it("redeploys to the open market when neither the page nor the tab is on a reservation", () => {
    const { redeploy, push } = setup();

    redeploy({});

    expect(push).toHaveBeenCalledWith("/new-deployment/configure");
  });

  it("files the new deployment into the project of the one it redeploys", () => {
    const { redeploy, store } = setup();

    redeploy({ sdl: "version: '2.0'", projectId: "project-b" });

    expect(store.get(deployTargetProjectIdAtom)).toBe("project-b");
  });

  it("never files a redeploy of a deployment in B into a project remembered from earlier", () => {
    const { redeploy, store } = setup({ rememberedProjectId: "project-a" });

    redeploy({ sdl: "version: '2.0'", projectId: "project-b" });

    expect(store.get(deployTargetProjectIdAtom)).toBe("project-b");
  });

  it("leaves the project to the picker when the source deployment's project is unknown", () => {
    const { redeploy, store } = setup({ rememberedProjectId: "project-a" });

    redeploy({ sdl: "version: '2.0'" });

    expect(store.get(deployTargetProjectIdAtom)).toBeNull();
  });

  function setup(input: { draftId?: string; rememberedProjectId?: string; tabReservationId?: string } = {}) {
    const push = vi.fn();
    const router = mock<ReturnType<typeof DEPENDENCIES.useRouter>>({ push });
    const createConfigureDraft = vi.fn<typeof DEPENDENCIES.createConfigureDraft>(() => input.draftId ?? "draft-id");
    const dependencies: typeof DEPENDENCIES = {
      useRouter: () => router,
      UrlService,
      createConfigureDraft,
      useTabReservationId: () => input.tabReservationId
    };
    const store = createStore();
    if (input.rememberedProjectId) store.set(deployTargetProjectIdAtom, input.rememberedProjectId);
    const redeploy = renderHook(() => useRedeploy(dependencies), {
      wrapper: ({ children }: PropsWithChildren) => createElement(Provider, { store }, children)
    }).result.current;
    return { redeploy, push, createConfigureDraft, store };
  }
});
