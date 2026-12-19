import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { DeployTarget } from "@src/hooks/useDeployTarget/useDeployTarget";
import type { DEPENDENCIES } from "./SaveAsTemplateButton";
import { SaveAsTemplateButton } from "./SaveAsTemplateButton";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildProject } from "@tests/seeders/project";

describe(SaveAsTemplateButton.name, () => {
  it("opens template mode on the configuration, named after the deployment and filed in the project being deployed into", async () => {
    const { saveAsTemplate } = setup({ sdl: "live-sdl", deploymentName: "nginx", projectId: "project-1" });

    await userEvent.click(screen.getByRole("button", { name: "Save as template" }));

    expect(saveAsTemplate).toHaveBeenCalledExactlyOnceWith({ sdl: "live-sdl", name: "nginx", projectId: "project-1" });
  });

  it("leaves the project to be asked for when none is chosen yet", async () => {
    const { saveAsTemplate } = setup({ sdl: "live-sdl", deploymentName: "nginx" });

    await userEvent.click(screen.getByRole("button", { name: "Save as template" }));

    expect(saveAsTemplate).toHaveBeenCalledExactlyOnceWith({ sdl: "live-sdl", name: "nginx", projectId: null });
  });

  it("cannot be used while the configuration is locked", () => {
    setup({ sdl: "live-sdl", disabled: true });

    expect(screen.getByRole("button", { name: "Save as template" })).toBeDisabled();
  });

  it("cannot be used before there is a configuration to save", () => {
    setup({ sdl: "" });

    expect(screen.getByRole("button", { name: "Save as template" })).toBeDisabled();
  });

  it("can be used once there is an unlocked configuration", () => {
    setup({ sdl: "live-sdl" });

    expect(screen.getByRole("button", { name: "Save as template" })).toBeEnabled();
  });

  it("is not offered while the template marketplace is off", () => {
    setup({ sdl: "live-sdl", isTemplateMarketplaceEnabled: false });

    expect(screen.queryByRole("button", { name: "Save as template" })).not.toBeInTheDocument();
  });

  function setup(input: { sdl: string; deploymentName?: string; projectId?: string; disabled?: boolean; isTemplateMarketplaceEnabled?: boolean }) {
    const saveAsTemplate = vi.fn();
    const useSaveAsTemplate: typeof DEPENDENCIES.useSaveAsTemplate = () => saveAsTemplate;
    const useFlag: typeof DEPENDENCIES.useFlag = flag => flag === "template_marketplace" && (input.isTemplateMarketplaceEnabled ?? true);
    const deployTarget = mock<DeployTarget>({ project: input.projectId ? buildProject({ id: input.projectId }) : undefined });
    const useConfigureDeployTarget: typeof DEPENDENCIES.useConfigureDeployTarget = () => deployTarget;

    render(
      <SaveAsTemplateButton
        sdl={input.sdl}
        deploymentName={input.deploymentName ?? "deployment"}
        disabled={input.disabled}
        dependencies={{ useFlag, useSaveAsTemplate, useConfigureDeployTarget }}
      />
    );

    return { saveAsTemplate };
  }
});
