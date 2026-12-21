import { mock } from "@akashnetwork/dev-config/test/mock";
import type { TemplateOutput } from "@akashnetwork/http-sdk";
import { describe, expect, it, vi } from "bun:test";

import type { DeploymentTemplateVersion } from "@src/types/deployment";
import type { DEPENDENCIES } from "./DeploymentTemplateSource";
import { DeploymentTemplateSource } from "./DeploymentTemplateSource";

import { render, screen } from "@testing-library/react";

describe(DeploymentTemplateSource.name, () => {
  it("links to the console template it was created from, with the version", () => {
    const { container } = setup({
      templateVersion: { templateId: "0b6c7e5e-3f0e-4d55-9a3e-6c1b9e0a2f11", title: "Nginx", version: 1 }
    });

    expect(screen.getByRole("link", { name: "Nginx" })).toHaveAttribute("href", "/template/0b6c7e5e-3f0e-4d55-9a3e-6c1b9e0a2f11");
    expect(container.textContent).toBe("From template Nginx·v1");
  });

  it("links to the gallery template it was created from", () => {
    const { container } = setup({ template: mock<TemplateOutput>({ id: "akash-network-awesome-akash-comfyui", name: "ComfyUI" }) });

    expect(screen.getByRole("link", { name: "ComfyUI" })).toHaveAttribute("href", "/templates/akash-network-awesome-akash-comfyui");
    expect(container.textContent).toBe("From template ComfyUI");
  });

  it("reads the template of the deployment it is given", () => {
    const { useDeploymentTemplate } = setup({});

    expect(useDeploymentTemplate).toHaveBeenCalledWith("1786440078202");
  });

  it("shows nothing for a deployment not created from a template it can name", () => {
    const { container } = setup({});

    expect(container).toBeEmptyDOMElement();
  });

  function setup(input: { template?: TemplateOutput; templateVersion?: DeploymentTemplateVersion }) {
    const useDeploymentTemplate = vi.fn<typeof DEPENDENCIES.useDeploymentTemplate>(() => ({
      templateId: input.template?.id,
      template: input.template,
      templateVersion: input.templateVersion
    }));

    const { container } = render(<DeploymentTemplateSource dseq="1786440078202" dependencies={{ useDeploymentTemplate }} />);

    return { container, useDeploymentTemplate };
  }
});
