import type { ComponentProps } from "react";
import { useState } from "react";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { TooltipProvider } from "@akashnetwork/ui/components";
import { describe, expect, it, vi } from "bun:test";

import { LOG_COLLECTOR_IMAGE } from "@src/config/log-collector.config";
import type { DeploymentDefinition } from "@src/hooks/useDeploymentDefinition/useDeploymentDefinition";
import type { Activity } from "@src/queries/useLatestActivitiesQuery";
import type { SdlBuilderFormValuesType } from "@src/types";
import type { DeploymentDto, DeploymentGroup, LeaseDto } from "@src/types/deployment";
import type { ApiProviderList } from "@src/types/provider";
import type { DefinitionImportProps } from "./DefinitionImport";
import { DEPENDENCIES, DeploymentUpdate } from "./DeploymentUpdate";
import type { DeploymentUpdateFormValues } from "./deploymentUpdateFormSchema";
import type { DeploymentSdlReplaceInput } from "./useDeploymentSdlReplace";
import type { DeploymentUpdateSubmitInput } from "./useDeploymentUpdateSubmit";

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildActivity } from "@tests/seeders/activity";

const STORED_SDL = `
version: "2.0"
services:
  web:
    image: ghcr.io/acme/storefront-web:2.8.1
    env:
      - MODE=dev
      - API_TOKEN=ac-secret://API_TOKEN
    credentials:
      host: ghcr.io
      username: ac-secret://REGISTRY_USERNAME
      password: ac-secret://REGISTRY_PASSWORD
    expose:
      - port: 3000
        as: 443
        to:
          - global: true
  api:
    image: ghcr.io/acme/storefront-api:2.8.1
    command:
      - node
    args:
      - server.js
    expose:
      - port: 8080
        as: 8080
        to:
          - service: web
  worker:
    image: busybox:1.36
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 1
        memory:
          size: 2Gi
        storage:
          - size: 10Gi
    api:
      resources:
        cpu:
          units: 1
        memory:
          size: 2Gi
        storage:
          - size: 10Gi
    worker:
      resources:
        cpu:
          units: 0.5
        memory:
          size: 512Mi
        storage:
          - size: 1Gi
  placement:
    edge-us:
      pricing:
        web:
          denom: uakt
          amount: 1000
        api:
          denom: uakt
          amount: 1000
    edge-eu:
      pricing:
        worker:
          denom: uakt
          amount: 1000
deployment:
  web:
    edge-us:
      profile: web
      count: 3
  api:
    edge-us:
      profile: api
      count: 1
  worker:
    edge-eu:
      profile: worker
      count: 1
`;

const SINGLE_SERVICE_SDL = `
version: "2.0"
services:
  web:
    image: nginx:1.25
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 0.5
        memory:
          size: 512Mi
        storage:
          - size: 1Gi
  placement:
    edge-us:
      pricing:
        web:
          denom: uakt
          amount: 1000
deployment:
  web:
    edge-us:
      profile: web
      count: 1
`;

const SDL_WITH_LEASED_IP = SINGLE_SERVICE_SDL.replace("          - global: true", "          - global: true\n            ip: edge-ip").replace(
  "profiles:",
  "endpoints:\n  edge-ip:\n    kind: ip\nprofiles:"
);

const SDL_WITH_LOG_COLLECTOR = SINGLE_SERVICE_SDL.replace(
  "profiles:",
  `  web-log-collector:
    image: ${LOG_COLLECTOR_IMAGE}
profiles:`
)
  .replace(
    "  placement:",
    `    web-log-collector:
      resources:
        cpu:
          units: 0.1
        memory:
          size: 128Mi
        storage:
          - size: 128Mi
  placement:`
  )
  .replace(
    "deployment:",
    `        web-log-collector:
          denom: uakt
          amount: 1000
deployment:
  web-log-collector:
    edge-us:
      profile: web-log-collector
      count: 1`
  );

const SDL_WITH_SSH = `
version: "2.0"
services:
  shell:
    image: ghcr.io/akash-network/ubuntu-2404-ssh:2
    env:
      - SSH_PUBKEY=ssh-ed25519 AAAAold
    expose:
      - port: 22
        as: 22
        to:
          - global: true
  web:
    image: nginx:1.25
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    shell:
      resources:
        cpu:
          units: 1
        memory:
          size: 1Gi
        storage:
          - size: 10Gi
    web:
      resources:
        cpu:
          units: 0.5
        memory:
          size: 512Mi
        storage:
          - size: 1Gi
  placement:
    edge-us:
      pricing:
        shell:
          denom: uakt
          amount: 1000
        web:
          denom: uakt
          amount: 1000
deployment:
  shell:
    edge-us:
      profile: shell
      count: 1
  web:
    edge-us:
      profile: web
      count: 1
`;

const SDL_WITH_SSH_CONTAINER = SDL_WITH_SSH.replace("ubuntu-2404-ssh:2", "ubuntu-2404-ssh:1");

const RECORDED_VERSION = "cmVjb3JkZWQ=";

const PROTECTED_SDL = STORED_SDL.replace("MODE=dev", "MODE=ac-secret://s0_e0");
const UPDATED_ELSEWHERE_SDL = STORED_SDL.replace("storefront-web:2.8.1", "storefront-web:3.0.0");

describe(DeploymentUpdate.name, () => {
  describe("the placements it shows", () => {
    it("shows every placement the definition declares, each with its services", () => {
      setup();

      const edgeUs = placementCard("edge-us");
      expect(within(edgeUs).getByRole("button", { name: /^web/ })).toBeInTheDocument();
      expect(within(edgeUs).getByRole("button", { name: /^api/ })).toBeInTheDocument();
      expect(within(placementCard("edge-eu")).getByRole("button", { name: /^worker/ })).toBeInTheDocument();
    });

    it("counts the placements and services", () => {
      setup();

      expect(screen.getByText("2 placements · 3 services")).toBeInTheDocument();
    });

    it("counts a single placement and service in the singular", () => {
      setup({ definition: { sdl: SINGLE_SERVICE_SDL } });

      expect(screen.getByText("1 placement · 1 service")).toBeInTheDocument();
    });

    it("leaves the log collector out, since it is managed for the user", () => {
      setup({ definition: { sdl: SDL_WITH_LOG_COLLECTOR } });

      expect(screen.getByText("1 placement · 1 service")).toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "web-log-collector" })).not.toBeInTheDocument();
    });

    it.each([
      { named: "no lease at all", leases: [] },
      { named: "no lease list", leases: null }
    ])("names a placement backed by $named without a provider or totals", ({ leases }) => {
      setup({ leases });

      const edgeUs = placementCard("edge-us");
      expect(within(edgeUs).getByRole("heading", { name: "edge-us" })).toBeInTheDocument();
      expect(within(edgeUs).queryByText("Mariner Cloud")).not.toBeInTheDocument();
      expect(within(edgeUs).queryByText("Storage")).not.toBeInTheDocument();
    });

    it("names the region and provider a placement runs on", () => {
      setup();

      const edgeUs = placementCard("edge-us");
      expect(within(edgeUs).getByText("us-east")).toBeInTheDocument();
      expect(within(edgeUs).getByText("Mariner Cloud")).toBeInTheDocument();
    });

    it("names the gpus the console read on a placement's lease", () => {
      setup({ leases: [leaseWithDetectedH100s(), leaseOn("edge-eu", "akash1eu")] });

      expect(within(placementCard("edge-us")).getByText("GPU").parentElement).toHaveTextContent("2\u00d7 H100");
    });

    it("holds the gpu model's place while the reading loads", () => {
      setup({ leases: [leaseWithDetectedH100s(), leaseOn("edge-eu", "akash1eu")], isLoadingLeaseGpus: true });

      expect(within(placementCard("edge-us")).getByTestId("gpu-model-skeleton")).toBeInTheDocument();
    });

    it("names the fields that stay locked after deploy on hover", async () => {
      setup();

      await userEvent.hover(screen.getByRole("button", { name: "Some fields are locked after deploy" }));

      expect(await screen.findByRole("tooltip")).toHaveTextContent(
        "Service name, hardware, replicas, and adding/removing exposed ports require a new deployment."
      );
    });

    it("shows each service's hardware as fixed for this lease", () => {
      setup();

      const web = serviceSection("web");
      expect(within(web).getByText("Fixed for this lease")).toBeInTheDocument();
      expect(within(web).getByLabelText("vCPU")).toHaveValue("1");
      expect(within(web).getByLabelText("vCPU")).toBeDisabled();
      expect(within(web).getByLabelText("Memory")).toHaveValue("2 Gi");
      expect(within(web).getByLabelText("Ephemeral storage")).toHaveValue("10 Gi");
      expect(within(web).getByLabelText("Instances")).toHaveValue("3");
    });

    it("collapses every service of a placement at once", async () => {
      setup();

      await userEvent.click(within(placementCard("edge-us")).getByRole("button", { name: "Collapse all" }));

      expect(screen.queryByRole("region", { name: "web" })).not.toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "api" })).not.toBeInTheDocument();
      expect(screen.getByRole("region", { name: "worker" })).toBeInTheDocument();
    });
  });

  describe("updating", () => {
    it("keeps Update deployment and Discard changes disabled until something changes", async () => {
      setup();

      expect(updateButton()).toBeDisabled();
      expect(screen.getByRole("button", { name: "Discard changes" })).toBeDisabled();

      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-hotfix");

      expect(updateButton()).toBeEnabled();
    });

    it("submits the seeded values beside the edited ones", async () => {
      const { submit } = setup();

      await userEvent.clear(within(serviceSection("web")).getByLabelText("Image"));
      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "ghcr.io/acme/storefront-web:2.9.0");
      await userEvent.click(updateButton());

      expect(submit).toHaveBeenCalledTimes(1);
      const [seed, current, options] = submit.mock.calls[0] as [SdlBuilderFormValuesType, SdlBuilderFormValuesType, { isRetry: boolean }];
      expect(options).toEqual({ isRetry: false });
      expect(serviceIn(seed, "web").image).toBe("ghcr.io/acme/storefront-web:2.8.1");
      expect(serviceIn(current, "web").image).toBe("ghcr.io/acme/storefront-web:2.9.0");
    });

    it("refuses an image no registry accepts, without submitting", async () => {
      const { submit } = setup();

      await userEvent.clear(within(serviceSection("web")).getByLabelText("Image"));
      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "Not An Image");
      await userEvent.click(updateButton());

      expect(await within(serviceSection("web")).findByText("Invalid docker image name.")).toBeInTheDocument();
      expect(submit).not.toHaveBeenCalled();
    });

    it("points out an emptied image as soon as the field is left", async () => {
      setup();

      await userEvent.clear(within(serviceSection("web")).getByLabelText("Image"));
      await userEvent.tab();

      expect(await within(serviceSection("web")).findByText("Docker image name is required.")).toBeInTheDocument();
    });

    it("discards the edits back to what the deployment runs", async () => {
      setup();

      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-hotfix");
      await userEvent.click(screen.getByRole("button", { name: "Discard changes" }));

      expect(within(serviceSection("web")).getByLabelText("Image")).toHaveValue("ghcr.io/acme/storefront-web:2.8.1");
      expect(updateButton()).toBeDisabled();
    });

    it("shows the refusal the api gave for the document", () => {
      setup({ sdlRefusal: "Invalid SDL: the image is not a valid reference" });

      expect(screen.getByRole("alert")).toHaveTextContent("Invalid SDL: the image is not a valid reference");
    });

    it("holds the form while an update runs", () => {
      setup({ isUpdating: true });

      expect(screen.getByRole("button", { name: "Updating…" })).toBeDisabled();
      expect(within(serviceSection("web")).getByLabelText("Image")).toBeDisabled();
    });

    it("guards the update on the version the form was seeded from", () => {
      const { submitInput } = setup();

      expect(submitInput()).toMatchObject({ dseq: "1234", manifestVersion: RECORDED_VERSION });
    });

    it("tells the page once an update lands", async () => {
      const { submit, submitInput, onUpdated } = setup();
      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-hotfix");
      await userEvent.click(updateButton());

      act(() => submitInput().onUpdated({ values: submittedValues(submit), manifestVersion: "bmV3" }));

      expect(onUpdated).toHaveBeenCalled();
    });

    it("takes a landed update as the new baseline before the definition refetches", async () => {
      const { submit, submitInput } = setup();
      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-hotfix");
      await userEvent.click(updateButton());

      act(() => submitInput().onUpdated({ values: submittedValues(submit), manifestVersion: "bmV3" }));

      expect(within(serviceSection("web")).getByLabelText("Image")).toHaveValue("ghcr.io/acme/storefront-web:2.8.1-hotfix");
      expect(updateButton()).toBeDisabled();
      expect(submitInput().manifestVersion).toBe("bmV3");
    });

    it("keeps guarding on the version it had when the api answers an update without one", async () => {
      const { submit, submitInput } = setup();
      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-hotfix");
      await userEvent.click(updateButton());

      act(() => submitInput().onUpdated({ values: submittedValues(submit), manifestVersion: undefined }));

      expect(submitInput().manifestVersion).toBe(RECORDED_VERSION);
    });

    it("keeps edits made after an update landed when its refetch arrives", async () => {
      const { submit, submitInput, showDefinition } = setup();
      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-hotfix");
      await userEvent.click(updateButton());
      act(() => submitInput().onUpdated({ values: submittedValues(submit), manifestVersion: "bmV3" }));

      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-2");
      showDefinition({ sdl: STORED_SDL.replace("storefront-web:2.8.1", "storefront-web:2.8.1-hotfix"), manifestVersion: "bmV3" });

      expect(within(serviceSection("web")).getByLabelText("Image")).toHaveValue("ghcr.io/acme/storefront-web:2.8.1-hotfix-2");
    });

    it("reloads the form from the new definition once an update lands, leaving nothing to discard", async () => {
      const { submit, submitInput, showDefinition } = setup();
      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-hotfix");
      await userEvent.click(updateButton());

      act(() => submitInput().onUpdated({ values: submittedValues(submit), manifestVersion: "bmV3" }));
      showDefinition({ sdl: STORED_SDL.replace("storefront-web:2.8.1", "storefront-web:2.8.1-hotfix") });

      expect(within(serviceSection("web")).getByLabelText("Image")).toHaveValue("ghcr.io/acme/storefront-web:2.8.1-hotfix");
      expect(updateButton()).toBeDisabled();
    });

    it("holds the form while it reloads after a change made elsewhere, so nothing typed meanwhile is lost", async () => {
      const { submitInput, showDefinition } = setup();
      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-mine");

      act(() => submitInput().onDefinitionChanged());

      expect(within(serviceSection("web")).getByLabelText("Image")).toBeDisabled();
      expect(updateButton()).toBeDisabled();

      showDefinition({ sdl: STORED_SDL.replace("storefront-web:2.8.1", "storefront-web:3.0.0"), manifestVersion: "bmV3" });

      expect(within(serviceSection("web")).getByLabelText("Image")).toBeEnabled();
    });

    it("reloads at once from a definition that arrived while the form was being edited", async () => {
      const { submitInput, showDefinition } = setup();
      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-mine");
      showDefinition({ sdl: STORED_SDL.replace("storefront-web:2.8.1", "storefront-web:3.0.0"), manifestVersion: "bmV3" });

      act(() => submitInput().onDefinitionChanged());

      expect(within(serviceSection("web")).getByLabelText("Image")).toHaveValue("ghcr.io/acme/storefront-web:3.0.0");
      expect(within(serviceSection("web")).getByLabelText("Image")).toBeEnabled();
      expect(submitInput().manifestVersion).toBe("bmV3");
    });

    it("lets go of the form when the reload after a conflict fails, keeping what was typed", async () => {
      const { submitInput } = setup();
      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-mine");
      act(() => submitInput().onDefinitionChanged());

      act(() => submitInput().onDefinitionReloadFailed());

      expect(within(serviceSection("web")).getByLabelText("Image")).toBeEnabled();
      expect(within(serviceSection("web")).getByLabelText("Image")).toHaveValue("ghcr.io/acme/storefront-web:2.8.1-mine");
    });

    it("does not reload over later edits once a failed reload has let go of the form", async () => {
      const { submitInput, showDefinition } = setup();
      act(() => submitInput().onDefinitionChanged());
      act(() => submitInput().onDefinitionReloadFailed());
      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-later");

      showDefinition({ sdl: STORED_SDL.replace("storefront-web:2.8.1", "storefront-web:3.0.0"), manifestVersion: "bmV3" });

      expect(within(serviceSection("web")).getByLabelText("Image")).toHaveValue("ghcr.io/acme/storefront-web:2.8.1-later");
    });

    it("keeps the services the user collapsed when its own update comes back", async () => {
      const { submit, submitInput, showDefinition } = setup();
      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-hotfix");
      await userEvent.click(updateButton());
      await userEvent.click(within(placementCard("edge-us")).getByRole("button", { name: "Collapse all" }));
      act(() => submitInput().onUpdated({ values: submittedValues(submit), manifestVersion: "bmV3" }));

      showDefinition({ sdl: STORED_SDL.replace("storefront-web:2.8.1", "storefront-web:2.8.1-hotfix"), manifestVersion: "bmV3" });

      expect(screen.queryByRole("region", { name: "web" })).not.toBeInTheDocument();
    });

    it("ignores a late copy of the definition a landed update replaced", async () => {
      const { submit, submitInput, showDefinition } = setup();
      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-hotfix");
      await userEvent.click(updateButton());
      act(() => submitInput().onUpdated({ values: submittedValues(submit), manifestVersion: "bmV3" }));

      showDefinition({ sdl: STORED_SDL, manifestVersion: RECORDED_VERSION, name: "renamed-meanwhile" });

      expect(within(serviceSection("web")).getByLabelText("Image")).toHaveValue("ghcr.io/acme/storefront-web:2.8.1-hotfix");
      expect(submitInput().manifestVersion).toBe("bmV3");
    });

    it("reloads over unsaved edits once the api reports the deployment changed elsewhere", async () => {
      const { submitInput, showDefinition } = setup();
      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-mine");

      act(() => submitInput().onDefinitionChanged());
      showDefinition({ sdl: STORED_SDL.replace("storefront-web:2.8.1", "storefront-web:3.0.0"), manifestVersion: "bmV3" });

      expect(within(serviceSection("web")).getByLabelText("Image")).toHaveValue("ghcr.io/acme/storefront-web:3.0.0");
    });

    it("diffs a later edit against the definition the form reloaded", async () => {
      const { submit, submitInput, showDefinition } = setup();
      showDefinition({ sdl: STORED_SDL.replace("storefront-web:2.8.1", "storefront-web:3.0.0"), manifestVersion: "bmV3" });

      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-hotfix");
      await userEvent.click(updateButton());

      const [seed] = submit.mock.calls[0] as [SdlBuilderFormValuesType];
      expect(serviceIn(seed, "web").image).toBe("ghcr.io/acme/storefront-web:3.0.0");
      expect(submitInput().manifestVersion).toBe("bmV3");
    });

    it("keeps unsaved edits when the definition refreshes on its own", async () => {
      const { showDefinition } = setup();
      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-mine");

      showDefinition({ sdl: STORED_SDL.replace("storefront-web:2.8.1", "storefront-web:3.0.0") });

      expect(within(serviceSection("web")).getByLabelText("Image")).toHaveValue("ghcr.io/acme/storefront-web:2.8.1-mine");
    });
  });

  describe("an update being applied in the background", () => {
    it("holds the form and says the update is being applied, so the user can leave the tab", () => {
      setup({ updatingDseqs: ["1234"] });

      expect(screen.getByText("An update is being applied to this deployment. You'll get a notification when it's done.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Updating…" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Discard changes" })).toBeDisabled();
      expect(within(serviceSection("web")).getByLabelText("Image")).toBeDisabled();
    });

    it("leaves the form free while only another deployment is being updated", async () => {
      setup({ updatingDseqs: ["999"] });

      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-hotfix");

      expect(updateButton()).toBeEnabled();
      expect(screen.queryByText(/An update is being applied/)).not.toBeInTheDocument();
    });
  });

  describe("an update that failed to apply", () => {
    it("says why and lets the saved configuration be applied again without a change", async () => {
      const { submit } = setup({
        failedUpdate: { manifestVersion: RECORDED_VERSION, error: { code: "update_failed", message: "The provider did not respond." } }
      });

      expect(screen.getByRole("alert")).toHaveTextContent(
        "The last update didn't go through, so the deployment isn't running this configuration yet. The provider did not respond."
      );

      await userEvent.click(updateButton());

      expect(submit).toHaveBeenCalledWith(expect.anything(), expect.anything(), { isRetry: true });
    });

    it("asks for another try when the failure gave no reason", () => {
      setup({ failedUpdate: { manifestVersion: RECORDED_VERSION } });

      expect(screen.getByRole("alert")).toHaveTextContent("Try updating it again.");
    });

    it("offers nothing for a failed version the form no longer holds", () => {
      setup({ failedUpdate: { manifestVersion: "b2xkZXI=" } });

      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(updateButton()).toBeDisabled();
    });

    it("offers nothing on a closed deployment", () => {
      setup({ deploymentState: "closed", failedUpdate: { manifestVersion: RECORDED_VERSION } });

      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });

  describe("variables and secrets", () => {
    it("masks a variable's value until it is revealed", async () => {
      setup();
      await openTab("web", /Vars & secrets/);

      const value = within(serviceSection("web")).getByLabelText("MODE value");
      expect(value).toHaveAttribute("type", "password");

      await userEvent.click(within(serviceSection("web")).getByRole("button", { name: "Show MODE value" }));

      expect(value).toHaveAttribute("type", "text");
    });

    it("shows a kept secret by name, with an empty box for a new value", async () => {
      setup();
      await openTab("web", /Vars & secrets/);

      const web = serviceSection("web");
      expect(within(web).getByLabelText("Secret 1 name")).toHaveValue("API_TOKEN");
      expect(within(web).getByLabelText("Secret 1 name")).toHaveAttribute("readonly");
      expect(within(web).getByLabelText("API_TOKEN value")).toBeEnabled();
      expect(within(web).getByLabelText("API_TOKEN value")).toHaveValue("");
      expect(within(web).getByLabelText("API_TOKEN value")).toHaveAttribute("placeholder", "Enter new value to update");
    });

    it("offers no way to read or copy a secret", async () => {
      setup();
      await openTab("web", /Vars & secrets/);

      const web = serviceSection("web");
      expect(within(web).getByLabelText("API_TOKEN value")).toHaveAttribute("type", "password");
      expect(within(web).queryByRole("button", { name: "Show API_TOKEN value" })).not.toBeInTheDocument();
      expect(within(web).queryByRole("button", { name: "Copy API_TOKEN value" })).not.toBeInTheDocument();
    });

    it("sends a new value typed for a kept secret under the name its reference carries", async () => {
      const { submit } = setup();
      await openTab("web", /Vars & secrets/);

      await userEvent.type(within(serviceSection("web")).getByLabelText("API_TOKEN value"), "rotated-token");
      await userEvent.click(updateButton());

      const [, current] = submit.mock.calls[0] as [SdlBuilderFormValuesType, DeploymentUpdateFormValues];
      expect(current.secretValues).toEqual({ API_TOKEN: "rotated-token" });
      expect(serviceIn(current, "web").env).toContainEqual(expect.objectContaining({ key: "API_TOKEN", value: "ac-secret://API_TOKEN" }));
    });

    it("says a new value takes effect only once the update is applied", async () => {
      setup();
      await openTab("web", /Vars & secrets/);

      expect(within(serviceSection("web")).getByText(/takes effect when you update the deployment/)).toBeInTheDocument();
    });

    it("changes and removes a variable", async () => {
      const { submit } = setup();
      await openTab("web", /Vars & secrets/);
      const web = serviceSection("web");

      await userEvent.click(within(web).getByRole("button", { name: "Remove MODE" }));
      await userEvent.click(updateButton());

      const [, current] = submit.mock.calls[0] as [SdlBuilderFormValuesType, SdlBuilderFormValuesType];
      expect(serviceIn(current, "web").env?.map(variable => variable.key)).toEqual(["API_TOKEN"]);
    });

    it("shows a variable renamed onto a secret's name as the clash, and sends nothing", async () => {
      const { submit } = setup();
      await openTab("web", /Vars & secrets/);
      const web = serviceSection("web");

      await userEvent.clear(within(web).getByLabelText("Variable 1 name"));
      await userEvent.type(within(web).getByLabelText("Variable 1 name"), "API_TOKEN");
      await userEvent.click(updateButton());

      expect(await within(web).findByText("This service already has a secret named API_TOKEN.")).toBeInTheDocument();
      expect(submit).not.toHaveBeenCalled();
    });

    it("removes a secret", async () => {
      const { submit } = setup();
      await openTab("web", /Vars & secrets/);

      await userEvent.click(within(serviceSection("web")).getByRole("button", { name: "Remove API_TOKEN" }));
      await userEvent.click(updateButton());

      const [, current] = submit.mock.calls[0] as [SdlBuilderFormValuesType, SdlBuilderFormValuesType];
      expect(serviceIn(current, "web").env?.map(variable => variable.key)).toEqual(["MODE"]);
    });

    it("adds a variable from the Add menu", async () => {
      const { submit } = setup();
      await openTab("web", /Vars & secrets/);
      const web = serviceSection("web");

      await userEvent.click(within(web).getByRole("button", { name: "Add" }));
      await userEvent.click(screen.getByRole("menuitem", { name: /Variable/ }));
      await userEvent.type(within(web).getByLabelText("Variable 2 name"), "LOG_LEVEL");
      await userEvent.type(within(web).getByLabelText("LOG_LEVEL value"), "debug");
      await userEvent.click(updateButton());

      const [, current] = submit.mock.calls[0] as [SdlBuilderFormValuesType, SdlBuilderFormValuesType];
      expect(serviceIn(current, "web").env).toContainEqual(expect.objectContaining({ key: "LOG_LEVEL", value: "debug" }));
    });

    it("adds a secret from the Add menu", async () => {
      const { submit } = setup();
      await openTab("web", /Vars & secrets/);
      const web = serviceSection("web");

      await userEvent.click(within(web).getByRole("button", { name: "Add" }));
      await userEvent.click(screen.getByRole("menuitem", { name: /Secret/ }));
      await userEvent.type(within(web).getByLabelText("Secret 2 name"), "STRIPE_KEY");
      await userEvent.type(within(web).getByLabelText("STRIPE_KEY value"), "sk-live-value");
      await userEvent.click(updateButton());

      const [, current] = submit.mock.calls[0] as [SdlBuilderFormValuesType, SdlBuilderFormValuesType];
      expect(serviceIn(current, "web").env).toContainEqual(expect.objectContaining({ key: "STRIPE_KEY", value: "sk-live-value", isSecret: true }));
    });

    it("refuses a secret added without a value, and sends nothing", async () => {
      const { submit } = setup();
      await openTab("web", /Vars & secrets/);
      const web = serviceSection("web");

      await userEvent.click(within(web).getByRole("button", { name: "Add" }));
      await userEvent.click(screen.getByRole("menuitem", { name: /Secret/ }));
      await userEvent.type(within(web).getByLabelText("Secret 2 name"), "STRIPE_KEY");
      await userEvent.click(updateButton());

      expect(await within(web).findByText("Enter a value for this secret.")).toBeInTheDocument();
      expect(submit).not.toHaveBeenCalled();
    });
  });

  describe("editing the SDL", () => {
    it("opens an editor holding the SDL the deployment runs", async () => {
      const { sdlEditorProps } = setup();

      await userEvent.click(editSdlButton());

      expect(sdlEditorProps()).toMatchObject({
        title: "Edit this deployment's SDL",
        description: expect.stringContaining("Leave each ac-secret:// reference as it is to keep its stored secret."),
        initialSdl: STORED_SDL,
        applyLabel: "Update deployment",
        isApplying: false,
        refusal: null
      });
    });

    it("replaces the deployment's SDL with the one applied in the editor", async () => {
      const { sdlEditorProps, replace } = setup();
      await userEvent.click(editSdlButton());

      act(() => sdlEditorProps().onImportSdl("version: edited"));

      expect(replace).toHaveBeenCalledWith("version: edited");
    });

    it("guards the replace on the SDL and version the editor opened with", async () => {
      const { replaceInput } = setup();
      expect(replaceInput()).toMatchObject({ dseq: "1234", loadedSdl: undefined, manifestVersion: undefined });

      await userEvent.click(editSdlButton());

      expect(replaceInput()).toMatchObject({ dseq: "1234", loadedSdl: STORED_SDL, manifestVersion: RECORDED_VERSION });
    });

    it("keeps the SDL and version the editor opened with when the deployment is updated elsewhere meanwhile", async () => {
      const { replaceInput, sdlEditorProps, showDefinition } = setup();
      await userEvent.click(editSdlButton());

      showDefinition({ sdl: UPDATED_ELSEWHERE_SDL, manifestVersion: "bmV3" });

      expect(replaceInput()).toMatchObject({ loadedSdl: STORED_SDL, manifestVersion: RECORDED_VERSION });
      expect(sdlEditorProps().initialSdl).toBe(STORED_SDL);
    });

    it("closes the editor when the page moves to another deployment", async () => {
      const { replaceInput, isSdlEditorOpen, showDeployment } = setup();
      await userEvent.click(editSdlButton());

      showDeployment("5678");

      expect(isSdlEditorOpen()).toBe(false);
      expect(replaceInput()).toMatchObject({ dseq: "5678", loadedSdl: undefined, manifestVersion: undefined });
    });

    it("keeps the editor closed when the page returns to the deployment it was opened for", async () => {
      const { isSdlEditorOpen, showDeployment } = setup();
      await userEvent.click(editSdlButton());

      showDeployment("5678");
      showDeployment("1234");

      expect(isSdlEditorOpen()).toBe(false);
    });

    it("starts from the current SDL and version when the editor opens again", async () => {
      const { replaceInput, sdlEditorProps, showDefinition } = setup();
      await userEvent.click(editSdlButton());
      showDefinition({ sdl: UPDATED_ELSEWHERE_SDL, manifestVersion: "bmV3" });
      act(() => sdlEditorProps().onClose());

      await userEvent.click(editSdlButton());

      expect(replaceInput()).toMatchObject({ loadedSdl: UPDATED_ELSEWHERE_SDL, manifestVersion: "bmV3" });
      expect(sdlEditorProps().initialSdl).toBe(UPDATED_ELSEWHERE_SDL);
    });

    it("closes the editor and tells the page once the replace lands", async () => {
      const { replaceInput, onUpdated, isSdlEditorOpen } = setup();
      await userEvent.click(editSdlButton());

      act(() => replaceInput().onReplaced());

      expect(isSdlEditorOpen()).toBe(false);
      expect(onUpdated).toHaveBeenCalled();
    });

    it("closes the editor when it is dismissed", async () => {
      const { sdlEditorProps, isSdlEditorOpen } = setup();
      await userEvent.click(editSdlButton());

      act(() => sdlEditorProps().onClose());

      expect(isSdlEditorOpen()).toBe(false);
    });

    it("hands the editor the refusal of the SDL last applied", async () => {
      const { sdlEditorProps } = setup({ replaceRefusal: "The network cannot change a running deployment's compute resources" });

      await userEvent.click(editSdlButton());

      expect(sdlEditorProps().refusal).toBe("The network cannot change a running deployment's compute resources");
    });

    it("holds the editor and the form while a replace runs", async () => {
      const { sdlEditorProps, rerenderWith } = setup();
      await userEvent.click(editSdlButton());

      rerenderWith({ isReplacing: true });

      expect(sdlEditorProps()).toMatchObject({ applyLabel: "Updating…", isApplying: true });
      expect(within(serviceSection("web")).getByLabelText("Image")).toBeDisabled();
    });

    it("drops the refusal of an earlier attempt when the editor opens again", async () => {
      const { clearRefusal } = setup();

      await userEvent.click(editSdlButton());

      expect(clearRefusal).toHaveBeenCalled();
    });

    it("keeps Edit SDL disabled while the form holds unsaved edits, and says why", async () => {
      setup();
      expect(editSdlButton()).not.toHaveAttribute("title");

      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-hotfix");

      expect(editSdlButton()).toBeDisabled();
      expect(editSdlButton()).toHaveAttribute("title", "Update or discard the changes in the form first.");
    });

    it("keeps Edit SDL disabled until the definition catches up with an update the form landed", async () => {
      const { submit, submitInput, showDefinition } = setup();
      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-hotfix");
      await userEvent.click(updateButton());
      act(() => submitInput().onUpdated({ values: submittedValues(submit), manifestVersion: "bmV3" }));

      expect(editSdlButton()).toBeDisabled();

      showDefinition({ manifestVersion: "bmV3" });

      expect(editSdlButton()).toBeEnabled();
    });

    it("keeps Edit SDL disabled when the stored secrets can no longer be read", () => {
      setup({ secretsUnreadable: true });

      expect(editSdlButton()).toBeDisabled();
    });

    it("offers no SDL editing on a closed deployment", () => {
      setup({ deploymentState: "closed" });

      expect(screen.queryByRole("button", { name: "Edit SDL" })).not.toBeInTheDocument();
    });
  });

  describe("ssh key", () => {
    it("shows the key a vm service runs with, and no key field on a service without one", () => {
      setup({ definition: { sdl: SDL_WITH_SSH } });

      expect(within(serviceSection("shell")).getByRole("textbox", { name: "SSH public key" })).toHaveValue("ssh-ed25519 AAAAold");
      expect(within(serviceSection("web")).queryByRole("textbox", { name: "SSH public key" })).not.toBeInTheDocument();
    });

    it("sends a new key as the service's SSH_PUBKEY, leaving the other services as they were", async () => {
      const { submit } = setup({ definition: { sdl: SDL_WITH_SSH } });
      const key = within(serviceSection("shell")).getByRole("textbox", { name: "SSH public key" });

      await userEvent.clear(key);
      await userEvent.type(key, "ssh-ed25519 AAAAnew");
      await userEvent.click(updateButton());

      const [seed, current] = submit.mock.calls[0] as [SdlBuilderFormValuesType, SdlBuilderFormValuesType];
      expect(serviceIn(current, "shell").env).toEqual([expect.objectContaining({ key: "SSH_PUBKEY", value: "ssh-ed25519 AAAAnew" })]);
      expect(serviceIn(current, "web").env).toEqual(serviceIn(seed, "web").env);
    });

    it("refuses a vm service left without a key, and sends nothing", async () => {
      const { submit } = setup({ definition: { sdl: SDL_WITH_SSH } });

      await userEvent.clear(within(serviceSection("shell")).getByRole("textbox", { name: "SSH public key" }));
      await userEvent.click(updateButton());

      expect(await within(serviceSection("shell")).findByText("SSH Public key is required.")).toBeInTheDocument();
      expect(submit).not.toHaveBeenCalled();
    });

    it("refuses a container left without the key it ran with, and sends nothing", async () => {
      const { submit } = setup({ definition: { sdl: SDL_WITH_SSH_CONTAINER } });

      await userEvent.clear(within(serviceSection("shell")).getByRole("textbox", { name: "SSH public key" }));
      await userEvent.click(updateButton());

      expect(await within(serviceSection("shell")).findByText("SSH Public key is required.")).toBeInTheDocument();
      expect(within(serviceSection("shell")).getByRole("textbox", { name: "SSH public key" })).toHaveValue("");
      expect(submit).not.toHaveBeenCalled();
    });

    it("asks for a key once a vm image is typed into a container, and sends nothing without one", async () => {
      const { submit } = setup({ definition: { sdl: SDL_WITH_SSH } });
      const image = within(serviceSection("web")).getByLabelText("Image");

      await userEvent.clear(image);
      await userEvent.type(image, "ghcr.io/akash-network/ubuntu-2404-ssh:2");
      await userEvent.click(updateButton());

      expect(await within(serviceSection("web")).findByText("SSH Public key is required.")).toBeInTheDocument();
      expect(within(serviceSection("web")).getByRole("textbox", { name: "SSH public key" })).toBeEnabled();
      expect(submit).not.toHaveBeenCalled();
    });

    it("keeps the key field once an update with a new key lands", async () => {
      const { submit, submitInput } = setup({ definition: { sdl: SDL_WITH_SSH_CONTAINER } });
      const key = within(serviceSection("shell")).getByRole("textbox", { name: "SSH public key" });
      await userEvent.clear(key);
      await userEvent.type(key, "ssh-ed25519 AAAAnew");
      await userEvent.click(updateButton());

      act(() => submitInput().onUpdated({ values: submittedValues(submit), manifestVersion: "bmV3" }));

      expect(within(serviceSection("shell")).getByRole("textbox", { name: "SSH public key" })).toHaveValue("ssh-ed25519 AAAAnew");
      expect(updateButton()).toBeDisabled();
    });

    it("holds the key while an update runs", () => {
      setup({ definition: { sdl: SDL_WITH_SSH }, isUpdating: true });

      expect(within(serviceSection("shell")).getByRole("textbox", { name: "SSH public key" })).toBeDisabled();
      expect(within(serviceSection("shell")).getByRole("button", { name: "Generate new key" })).toBeDisabled();
    });
  });

  describe("command and ports", () => {
    it("edits the command and its arguments", async () => {
      const { submit } = setup();
      await openTab("api", /Command/);
      const api = serviceSection("api");

      await userEvent.clear(within(api).getByRole("textbox", { name: "Command" }));
      await userEvent.type(within(api).getByRole("textbox", { name: "Command" }), "bun");
      await userEvent.click(updateButton());

      const [, current] = submit.mock.calls[0] as [SdlBuilderFormValuesType, SdlBuilderFormValuesType];
      expect(serviceIn(current, "api").command).toEqual({ command: "bun", arg: "server.js" });
    });

    it("shows each exposed port with its protocol and routing, and lets only the port numbers change", () => {
      setup();

      const web = serviceSection("web");
      expect(within(web).getByLabelText("Port (internal)")).toHaveValue(3000);
      expect(within(web).getByLabelText("Port (internal)")).toBeEnabled();
      expect(within(web).getByLabelText("As (external)")).toHaveValue(443);
      expect(within(web).getByLabelText("As (external)")).toBeEnabled();
      expect(within(web).getByLabelText("Protocol")).toHaveValue("HTTP");
      expect(within(web).getByLabelText("Protocol")).toBeDisabled();
      expect(within(web).getByLabelText("Routing")).toHaveValue("Public (any IP)");
      expect(within(web).getByLabelText("Routing")).toBeDisabled();
      expect(within(serviceSection("api")).getByLabelText("Routing")).toHaveValue("Internal");
    });

    it("moves a container port and the port it is exposed as", async () => {
      const { submit } = setup();
      const api = serviceSection("api");

      await userEvent.clear(within(api).getByLabelText("Port (internal)"));
      await userEvent.type(within(api).getByLabelText("Port (internal)"), "8081");
      await userEvent.clear(within(api).getByLabelText("As (external)"));
      await userEvent.type(within(api).getByLabelText("As (external)"), "9090");
      await userEvent.click(updateButton());

      expect(serviceIn(submittedValues(submit), "api").expose[0]).toMatchObject({ port: 8081, as: 9090 });
    });

    it("reads a port typed in exponent notation as the number it spells", async () => {
      const { submit } = setup();
      const api = serviceSection("api");

      fireEvent.change(within(api).getByLabelText("Port (internal)"), { target: { value: "8e3" } });
      await userEvent.click(updateButton());

      expect(serviceIn(submittedValues(submit), "api").expose[0]).toMatchObject({ port: 8000 });
    });

    it("refuses a port with a decimal part instead of rounding it", async () => {
      const { submit } = setup();
      const port = within(serviceSection("api")).getByLabelText("Port (internal)");

      fireEvent.change(port, { target: { value: "80.5" } });
      await userEvent.click(updateButton());

      expect(port).toHaveValue(80.5);
      expect(port).toBeInvalid();
      expect(submit).not.toHaveBeenCalled();
    });

    it("refuses moving a public endpoint onto port 80 and says why", async () => {
      const { submit } = setup();
      const web = serviceSection("web");

      await userEvent.clear(within(web).getByLabelText("As (external)"));
      await userEvent.type(within(web).getByLabelText("As (external)"), "80");
      await userEvent.click(updateButton());

      expect(within(web).getByText("This endpoint is reached on a random public port, so moving it onto 80 needs a new deployment.")).toBeInTheDocument();
      expect(submit).not.toHaveBeenCalled();
    });

    it("refuses a port left empty", async () => {
      const { submit } = setup();
      const web = serviceSection("web");

      await userEvent.clear(within(web).getByLabelText("Port (internal)"));
      await userEvent.click(updateButton());

      expect(within(web).getByLabelText("Port (internal)")).toHaveValue(null);
      expect(within(web).getByText("Enter a port number.")).toBeInTheDocument();
      expect(submit).not.toHaveBeenCalled();
    });

    it("keeps the numbers of a port reached through a leased IP read-only", () => {
      setup({ definition: { sdl: SDL_WITH_LEASED_IP } });

      const web = serviceSection("web");
      expect(within(web).getByLabelText("Port (internal)")).toBeDisabled();
      expect(within(web).getByLabelText("As (external)")).toBeDisabled();
      expect(within(web).getByText("This port is reached through a leased IP, so its numbers can't change without a new deployment.")).toBeInTheDocument();
    });
  });

  describe("variables the console protected when the deployment was created", () => {
    it("explains beside the service's secrets why their values are hidden, and offers no restore", async () => {
      setup({ definition: { sdl: PROTECTED_SDL } });
      await openTab("web", /Vars & secrets/);

      expect(within(serviceSection("web")).getByText(/so their values can't be shown/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Restore/ })).not.toBeInTheDocument();
    });

    it("still explains them in the read-only tab of a closed deployment", async () => {
      setup({ deploymentState: "closed", definition: { sdl: PROTECTED_SDL } });
      await openTab("web", /Vars & secrets/);

      expect(within(serviceSection("web")).getByText(/so their values can't be shown/)).toBeInTheDocument();
    });

    it("leaves the explanation out of the placements list", () => {
      setup({ definition: { sdl: PROTECTED_SDL } });

      expect(screen.queryByText(/so their values can't be shown/)).not.toBeInTheDocument();
    });

    it("says nothing about a secret the user named", async () => {
      setup();
      await openTab("web", /Vars & secrets/);

      expect(within(serviceSection("web")).queryByText(/so their values can't be shown/)).not.toBeInTheDocument();
    });

    it("says nothing about a new secret whose value looks like one the console named", async () => {
      setup();
      await openTab("web", /Vars & secrets/);
      const web = serviceSection("web");

      await userEvent.click(within(web).getByRole("button", { name: "Add" }));
      await userEvent.click(screen.getByRole("menuitem", { name: /Secret/ }));
      await userEvent.type(within(web).getByLabelText("Secret 2 name"), "COPIED");
      await userEvent.type(within(web).getByLabelText("COPIED value"), "ac-secret://s0_e0");

      expect(within(web).queryByText(/so their values can't be shown/)).not.toBeInTheDocument();
    });
  });

  describe("the private registry", () => {
    it("shows the host and keeps the credentials without showing them", async () => {
      setup();

      await userEvent.click(within(serviceSection("web")).getByRole("button", { name: /Private registry/ }));

      const web = serviceSection("web");
      expect(within(web).getByLabelText("Registry host")).toHaveValue("ghcr.io");
      expect(within(web).getByLabelText("Registry username")).toHaveValue("");
      expect(within(web).getByLabelText("Registry username")).toHaveAttribute("placeholder", "Kept from your deployment");
      expect(within(web).getByLabelText("Registry password")).toHaveValue("");
      expect(within(web).getByLabelText("Registry password")).toHaveAttribute("type", "password");
    });

    it("sends a new registry password under the name its kept reference carries", async () => {
      const { submit } = setup();
      await userEvent.click(within(serviceSection("web")).getByRole("button", { name: /Private registry/ }));

      await userEvent.type(within(serviceSection("web")).getByLabelText("Registry password"), "new-registry-password");
      await userEvent.click(updateButton());

      const [, current] = submit.mock.calls[0] as [SdlBuilderFormValuesType, DeploymentUpdateFormValues];
      expect(current.secretValues).toEqual({ REGISTRY_PASSWORD: "new-registry-password" });
      expect(serviceIn(current, "web").credentials).toMatchObject({ password: "ac-secret://REGISTRY_PASSWORD" });
    });

    it("stops pulling from a private registry", async () => {
      const { submit } = setup();
      await userEvent.click(within(serviceSection("web")).getByRole("button", { name: /Private registry/ }));

      await userEvent.click(within(serviceSection("web")).getByRole("button", { name: "Stop using a private registry" }));
      await userEvent.click(updateButton());

      const [, current] = submit.mock.calls[0] as [SdlBuilderFormValuesType, SdlBuilderFormValuesType];
      expect(serviceIn(current, "web")).toMatchObject({ hasCredentials: false, credentials: undefined });
    });

    it("adds registry credentials to a service that pulls a public image", async () => {
      const { submit } = setup();
      await userEvent.click(within(serviceSection("worker")).getByRole("button", { name: /Private registry/ }));
      const worker = serviceSection("worker");

      await userEvent.click(within(worker).getByRole("button", { name: "Add registry credentials" }));
      await userEvent.clear(within(worker).getByLabelText("Registry host"));
      await userEvent.type(within(worker).getByLabelText("Registry host"), "ghcr.io");
      await userEvent.type(within(worker).getByLabelText("Registry username"), "robot");
      await userEvent.type(within(worker).getByLabelText("Registry password"), "robot-password");
      await userEvent.click(updateButton());

      const [, current] = submit.mock.calls[0] as [SdlBuilderFormValuesType, SdlBuilderFormValuesType];
      expect(serviceIn(current, "worker")).toMatchObject({
        hasCredentials: true,
        credentials: { host: "ghcr.io", username: "robot", password: "robot-password" }
      });
    });
  });

  describe("a deployment whose stored secrets the console can no longer read", () => {
    it("explains it and holds back the update, even with an edit to send", async () => {
      setup({ secretsUnreadable: true });

      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-next");

      expect(screen.getByText(/can no longer read this deployment's stored secrets/)).toBeInTheDocument();
      expect(updateButton()).toBeDisabled();
    });

    it("offers a redeploy that asks for the secret values again", async () => {
      const { onRedeployWithNewSecrets, onRedeploy } = setup({ secretsUnreadable: true });

      await userEvent.click(screen.getByRole("button", { name: "Redeploy and enter secrets" }));

      expect(onRedeployWithNewSecrets).toHaveBeenCalled();
      expect(onRedeploy).not.toHaveBeenCalled();
    });
  });

  describe("a deployment the console holds no definition for", () => {
    it("offers to import one, handing over this browser's copy", () => {
      const { DefinitionImport } = setup({ definition: { source: "local", manifestVersion: undefined, isRecordedByConsole: false } });

      expect(screen.getByText("definition-import")).toBeInTheDocument();
      expect(DefinitionImport.mock.calls[0][0]).toMatchObject({ browserSdl: STORED_SDL, deployment: expect.objectContaining({ dseq: "1234" }) });
      expect(screen.queryByText("raw-editor")).not.toBeInTheDocument();
    });

    it("offers to import one with nothing to start from when no copy exists", () => {
      const { DefinitionImport } = setup({ definition: { source: "absent", sdl: undefined, manifestVersion: undefined, isRecordedByConsole: false } });

      expect(DefinitionImport.mock.calls[0][0]).toMatchObject({ browserSdl: undefined });
    });

    it("tells the page once a definition is imported", () => {
      const { DefinitionImport, onUpdated } = setup({
        definition: { source: "absent", sdl: undefined, manifestVersion: undefined, isRecordedByConsole: false }
      });

      DefinitionImport.mock.calls[0][0].onImported();

      expect(onUpdated).toHaveBeenCalled();
    });

    it("starts the import over when the page moves to another deployment", () => {
      const { showDeployment } = setup({ definition: { source: "local", manifestVersion: undefined, isRecordedByConsole: false } });

      showDeployment("5678");

      expect(screen.getByText("import started for 5678")).toBeInTheDocument();
    });

    it("keeps the raw editor for a definition the console holds but cannot use here", () => {
      setup({ definition: { source: "local", manifestVersion: undefined, isRecordedByConsole: true } });

      expect(screen.getByText("raw-editor")).toBeInTheDocument();
      expect(screen.queryByText("definition-import")).not.toBeInTheDocument();
    });
  });

  describe("saving the deployment as a template", () => {
    it("offers Save as template beside Update deployment when the tab is given a way to", async () => {
      const { onSaveAsTemplate } = setup({ offersSaveAsTemplate: true });

      await userEvent.click(screen.getByRole("button", { name: "Save as template" }));

      expect(onSaveAsTemplate).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "Update deployment" })).toBeInTheDocument();
    });

    it("holds Save as template while there are edits that are not applied", async () => {
      setup({ offersSaveAsTemplate: true });
      expect(screen.getByRole("button", { name: "Save as template" })).toBeEnabled();

      await userEvent.type(within(serviceSection("web")).getByLabelText("Image"), "-hotfix");

      expect(screen.getByRole("button", { name: "Save as template" })).toBeDisabled();
    });

    it.each([
      { named: "an update is being sent", input: { isUpdating: true } },
      { named: "an update is applying in the background", input: { updatingDseqs: ["1234"] } }
    ])("holds Save as template while $named", ({ input }) => {
      setup({ offersSaveAsTemplate: true, ...input });

      expect(screen.getByRole("button", { name: "Save as template" })).toBeDisabled();
    });

    it("offers no Save as template when the tab is given no way to", () => {
      setup();

      expect(screen.queryByRole("button", { name: "Save as template" })).not.toBeInTheDocument();
    });

    it("offers no Save as template on a closed deployment when the tab is given no way to", () => {
      setup({ deploymentState: "closed" });

      expect(screen.queryByRole("button", { name: "Save as template" })).not.toBeInTheDocument();
    });
  });

  describe("a deployment it cannot update", () => {
    it("shows a closed deployment read-only and offers a redeploy instead", async () => {
      const { onRedeploy } = setup({ deploymentState: "closed" });

      expect(within(serviceSection("web")).getByLabelText("Image")).toBeDisabled();
      expect(screen.queryByRole("button", { name: "Update deployment" })).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "Redeploy" }));

      expect(onRedeploy).toHaveBeenCalled();
    });

    it("offers Save as template beside Redeploy on a closed deployment", async () => {
      const { onSaveAsTemplate } = setup({ deploymentState: "closed", offersSaveAsTemplate: true });

      await userEvent.click(screen.getByRole("button", { name: "Save as template" }));

      expect(onSaveAsTemplate).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "Redeploy" })).toBeInTheDocument();
    });

    it.each([
      { named: "a copy only this browser holds", definition: { source: "local" as const, manifestVersion: undefined } },
      { named: "no usable copy at all", definition: { source: "absent" as const, manifestVersion: undefined } }
    ])("falls back to the raw editor for $named", ({ definition }) => {
      setup({ definition });

      expect(screen.getByText("raw-editor")).toBeInTheDocument();
      expect(screen.getByText(/has no up-to-date copy/)).toBeInTheDocument();
      expect(screen.queryByText("2 placements · 3 services")).not.toBeInTheDocument();
    });

    it.each([
      { named: "no sdl", definition: { sdl: undefined } },
      { named: "no manifest version to guard on", definition: { manifestVersion: undefined } }
    ])("falls back to the raw editor for an api copy with $named", ({ definition }) => {
      setup({ definition });

      expect(screen.getByText("raw-editor")).toBeInTheDocument();
      expect(screen.getByText(/has no up-to-date copy/)).toBeInTheDocument();
    });

    it("falls back to the raw editor when the stored copy cannot be read into the form", () => {
      setup({ definition: { sdl: "services: [not, a, map" } });

      expect(screen.getByText("raw-editor")).toBeInTheDocument();
      expect(screen.getByText("The configuration the console stored could not be read into the form, so it is shown as raw SDL.")).toBeInTheDocument();
    });

    it("never mounts the raw editor while the definition arrives", () => {
      const { showDefinition, rawEditorRenders } = setup({ definition: { source: "resolving", sdl: undefined, manifestVersion: undefined } });

      showDefinition({ source: "api", sdl: STORED_SDL, manifestVersion: RECORDED_VERSION });

      expect(screen.getByText("2 placements · 3 services")).toBeInTheDocument();
      expect(rawEditorRenders()).toBe(0);
    });

    it("waits for the definition before showing anything", () => {
      setup({ definition: { source: "resolving", sdl: undefined } });

      expect(screen.getByTestId("deployment-update-resolving")).toBeInTheDocument();
      expect(screen.queryByText("raw-editor")).not.toBeInTheDocument();
    });
  });

  function placementCard(name: string) {
    return screen.getByRole("group", { name: `Placement ${name}` });
  }

  function serviceSection(title: string) {
    return screen.getByRole("region", { name: title });
  }

  function editSdlButton() {
    return screen.getByRole("button", { name: "Edit SDL" });
  }

  function updateButton() {
    return screen.getByRole("button", { name: "Update deployment" });
  }

  async function openTab(service: string, tab: RegExp) {
    await userEvent.click(within(serviceSection(service)).getByRole("tab", { name: tab }));
  }

  function submittedValues(submit: ReturnType<typeof vi.fn>) {
    return (submit.mock.calls[0] as [SdlBuilderFormValuesType, SdlBuilderFormValuesType])[1];
  }

  function serviceIn(values: SdlBuilderFormValuesType, title: string) {
    const service = values.services.find(candidate => candidate.title === title);
    if (!service) throw new Error(`no service ${title}`);
    return service;
  }

  function leaseOn(placement: string, provider: string) {
    return mock<LeaseDto>({
      id: `${placement}-lease`,
      provider,
      state: "active",
      cpuAmount: 2,
      memoryAmount: 4 * 1024 ** 3,
      storageAmount: 20 * 1024 ** 3,
      gpuAmount: 0,
      group: mock<DeploymentGroup>({ group_spec: mock<DeploymentGroup["group_spec"]>({ name: placement, resources: [] }) })
    });
  }

  function leaseWithDetectedH100s() {
    const lease = leaseOn("edge-us", "akash1us");
    lease.gpuAmount = 2;
    lease.detectedGpus = {
      services: [{ service: "web", gpus: [{ vendor: "nvidia", model: null, displayName: "H100", memoryMb: 0, interface: null, count: 2 }] }],
      driverVersion: null,
      detectedAt: "2026-09-21T10:00:00.000Z"
    };
    return lease;
  }

  function setup(
    input: {
      definition?: Partial<DeploymentDefinition>;
      deploymentState?: string;
      isUpdating?: boolean;
      sdlRefusal?: string | null;
      secretsUnreadable?: boolean;
      leases?: LeaseDto[] | null;
      isLoadingLeaseGpus?: boolean;
      updatingDseqs?: string[];
      failedUpdate?: Activity["meta"];
      offersSaveAsTemplate?: boolean;
      replaceRefusal?: string;
    } = {}
  ) {
    const submit = vi.fn();
    const replace = vi.fn(async (_sdl: string) => undefined);
    const clearRefusal = vi.fn();
    let isReplacing = false;
    let capturedReplaceInput: DeploymentSdlReplaceInput | undefined;
    const useDeploymentSdlReplace: typeof DEPENDENCIES.useDeploymentSdlReplace = replaceInput => {
      capturedReplaceInput = replaceInput;
      return { replace, isReplacing, refusal: input.replaceRefusal ?? null, clearRefusal };
    };
    const ImportSdlDialog = vi.fn((_props: ComponentProps<typeof DEPENDENCIES.ImportSdlDialog>) => <div>sdl-editor</div>);
    let capturedSubmitInput: DeploymentUpdateSubmitInput | undefined;
    const useDeploymentUpdateSubmit: typeof DEPENDENCIES.useDeploymentUpdateSubmit = submitInput => {
      capturedSubmitInput = submitInput;
      return { submit, isUpdating: input.isUpdating ?? false, sdlRefusal: input.sdlRefusal ?? null, secretsUnreadable: input.secretsUnreadable ?? false };
    };
    const useUpdatingDeployments: typeof DEPENDENCIES.useUpdatingDeployments = () => new Set(input.updatingDseqs ?? []);
    const useFailedDeploymentUpdate: typeof DEPENDENCIES.useFailedDeploymentUpdate = dseq =>
      input.failedUpdate && buildActivity({ type: "deployment_update", status: "failed", meta: { dseq, ...input.failedUpdate } });
    const onUpdated = vi.fn();
    const onRedeploy = vi.fn();
    const onRedeployWithNewSecrets = vi.fn();
    const onSaveAsTemplate = vi.fn();
    const RawEditor = vi.fn(() => <div>raw-editor</div>);
    const DefinitionImport = vi.fn(DefinitionImportDouble);
    const deployment = mock<DeploymentDto>({ dseq: "1234", state: input.deploymentState ?? "active" });
    const leases = input.leases === undefined ? [leaseOn("edge-us", "akash1us"), leaseOn("edge-eu", "akash1eu")] : input.leases;
    const providers = [
      mock<ApiProviderList>({ owner: "akash1us", organization: "Mariner Cloud", attributes: [{ key: "region", value: "us-east" }] }),
      mock<ApiProviderList>({ owner: "akash1eu", organization: "Harbor Compute", attributes: [{ key: "region", value: "eu-west" }] })
    ];

    const definitionOf = (overrides: Partial<DeploymentDefinition>): DeploymentDefinition => ({
      sdl: STORED_SDL,
      name: "acme-storefront",
      source: "api",
      manifestVersion: RECORDED_VERSION,
      ...input.definition,
      ...overrides
    });

    const tabFor = (definition: DeploymentDefinition, shownDeployment = deployment) => (
      <DeploymentUpdate
        deployment={shownDeployment}
        leases={leases}
        providers={providers}
        isLoadingLeaseGpus={input.isLoadingLeaseGpus}
        definition={definition}
        onUpdated={onUpdated}
        onRedeploy={onRedeploy}
        onRedeployWithNewSecrets={onRedeployWithNewSecrets}
        onSaveAsTemplate={input.offersSaveAsTemplate ? onSaveAsTemplate : undefined}
        fallback={<RawEditor />}
        dependencies={{
          ...DEPENDENCIES,
          useDeploymentUpdateSubmit,
          useDeploymentSdlReplace,
          useUpdatingDeployments,
          useFailedDeploymentUpdate,
          DefinitionImport,
          ImportSdlDialog
        }}
      />
    );
    const { rerender } = render(tabFor(definitionOf({})), { wrapper: TooltipProvider });

    const rerenderWith = (state: { isReplacing: boolean }) => {
      isReplacing = state.isReplacing;
      rerender(tabFor(definitionOf({})));
    };
    const replaceInput = () => {
      if (!capturedReplaceInput) throw new Error("the replace hook was never called");
      return capturedReplaceInput;
    };
    const sdlEditorProps = () => {
      const lastCall = ImportSdlDialog.mock.lastCall;
      if (!lastCall) throw new Error("the sdl editor never opened");
      return lastCall[0] as ComponentProps<typeof DEPENDENCIES.ImportSdlDialog> & { onImportSdl: (sdl: string) => void };
    };

    const showDefinition = (overrides: Partial<DeploymentDefinition>) => rerender(tabFor(definitionOf(overrides)));
    const showDeployment = (dseq: string) => rerender(tabFor(definitionOf({}), mock<DeploymentDto>({ dseq, state: deployment.state })));
    const submitInput = () => {
      if (!capturedSubmitInput) throw new Error("the submit hook was never called");
      return capturedSubmitInput;
    };

    return {
      submit,
      onUpdated,
      onRedeploy,
      onRedeployWithNewSecrets,
      onSaveAsTemplate,
      DefinitionImport,
      showDefinition,
      showDeployment,
      submitInput,
      replace,
      clearRefusal,
      replaceInput,
      rerenderWith,
      sdlEditorProps,
      isSdlEditorOpen: () => screen.queryByText("sdl-editor") !== null,
      rawEditorRenders: () => RawEditor.mock.calls.length
    };
  }

  function DefinitionImportDouble({ deployment }: DefinitionImportProps) {
    const [dseqWhenMounted] = useState(deployment.dseq);
    return (
      <>
        <div>definition-import</div>
        <div>import started for {dseqWhenMounted}</div>
      </>
    );
  }
});
