import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { ForwardedPort, LeaseStatusDto } from "@src/queries/useLeaseQuery";
import type { LeaseDto } from "@src/types/deployment";
import type { ApiProviderList } from "@src/types/provider";
import { SSH_VM_IMAGES } from "@src/utils/sdl/vmImages";
import { DEPENDENCIES, DeploymentGettingStarted } from "./DeploymentGettingStarted";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const VM_SDL = buildSdl({ vm: SSH_VM_IMAGES["Ubuntu 24.04"] });

describe(DeploymentGettingStarted.name, () => {
  it("shows the ssh command for a live lease whose SSH service is reachable", () => {
    setup({ forwardedPorts: { vm: [forwardedPort({ host: "provider.example.com", externalPort: 31022 })] } });

    expect(screen.getByRole("heading", { name: "Getting started" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Connect over SSH" })).toBeInTheDocument();
    expect(screen.getByLabelText("Prepare the SSH key")).toHaveTextContent("mkdir -p ~/akash-key && unzip -o ~/Downloads/keypair.zip -d ~/akash-key");
    expect(screen.getByLabelText("Prepare the SSH key")).toHaveTextContent("chmod 600 ~/akash-key/id_rsa");
    expect(screen.getByLabelText("SSH command for vm")).toHaveTextContent("ssh -i ~/akash-key/id_rsa -o IdentitiesOnly=yes -p 31022 root@provider.example.com");
    expect(screen.getByText(/There is no password/)).toBeInTheDocument();
    expect(screen.getByText("If you deployed with your own key, use its path in the command.")).toBeInTheDocument();
  });

  it("names each command's service when more than one service runs SSH", () => {
    setup({
      sdl: buildSdl({ vm: SSH_VM_IMAGES["Ubuntu 24.04"], worker: SSH_VM_IMAGES["Debian 11"] }),
      forwardedPorts: { vm: [forwardedPort({ externalPort: 31022 })], worker: [forwardedPort({ externalPort: 32022 })] }
    });

    expect(screen.getByText("vm")).toBeInTheDocument();
    expect(screen.getByText("worker")).toBeInTheDocument();
    expect(screen.getByLabelText("SSH command for worker")).toHaveTextContent("-p 32022");
  });

  it("shows the command when only some of the services run SSH", () => {
    setup({
      sdl: buildSdl({ web: "nginx:latest", vm: SSH_VM_IMAGES["Ubuntu 24.04"] }),
      forwardedPorts: { web: [forwardedPort({ port: 80 })], vm: [forwardedPort({ externalPort: 31022 })] }
    });

    expect(screen.getByLabelText("SSH command for vm")).toHaveTextContent("-p 31022");
  });

  it("shows the command once a definition with an SSH service replaces one without", () => {
    const { container, rerenderWithSdl } = setup({ sdl: buildSdl({ web: "nginx:latest" }), forwardedPorts: { vm: [forwardedPort()] } });
    expect(container).toBeEmptyDOMElement();

    rerenderWithSdl(VM_SDL);

    expect(screen.getByLabelText("SSH command for vm")).toBeInTheDocument();
  });

  it("leaves the service name off when a single service runs SSH", () => {
    setup({ forwardedPorts: { vm: [forwardedPort()] } });

    expect(screen.queryByText("vm")).not.toBeInTheDocument();
  });

  it("polls the status of the live leases only, each with its provider", () => {
    const liveLease = buildLease({ id: "live", provider: "akash1live" });
    const liveProvider = mock<ApiProviderList>({ owner: "akash1live" });
    const { useLeaseStatuses } = setup({
      leases: [buildLease({ id: "closed", provider: "akash1gone", state: "closed" }), liveLease],
      providers: [mock<ApiProviderList>({ owner: "akash1gone" }), liveProvider],
      forwardedPorts: { vm: [forwardedPort()] }
    });

    expect(useLeaseStatuses).toHaveBeenCalledWith([{ lease: liveLease, provider: liveProvider }], { refetchInterval: 30_000 });
  });

  it("stays off the page without polling when no service runs SSH", () => {
    const { container, useLeaseStatuses } = setup({ sdl: buildSdl({ web: "nginx:latest" }), forwardedPorts: { web: [forwardedPort()] } });

    expect(container).toBeEmptyDOMElement();
    expect(useLeaseStatuses).toHaveBeenCalledWith([], { refetchInterval: 30_000 });
  });

  it("holds the command's place while the lease status loads", () => {
    setup({ isLoading: true });

    expect(screen.getByRole("heading", { name: "Connect over SSH" })).toBeInTheDocument();
    expect(screen.getByTestId("ssh-command-skeleton")).toBeInTheDocument();
  });

  it("stays off the page once the provider reports no forwarded SSH port", () => {
    const { container } = setup({ forwardedPorts: { vm: [forwardedPort({ port: 80 })] } });

    expect(container).toBeEmptyDOMElement();
  });

  it("links to the guide of the template the deployment was created from, under the SSH steps", async () => {
    const { open } = setup({ forwardedPorts: { vm: [forwardedPort()] }, templateName: "Ubuntu VM" });

    expect(screen.getByLabelText("SSH command for vm")).toBeInTheDocument();
    expect(screen.getByText("Ubuntu VM")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Read the template guide" }));

    expect(open).toHaveBeenCalledOnce();
  });

  it("shows the template guide on its own when no service runs SSH", () => {
    setup({ sdl: buildSdl({ web: "nginx:latest" }), templateName: "Stable Diffusion XL" });

    expect(screen.getByRole("heading", { name: "Getting started" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Read the template guide" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Connect over SSH" })).not.toBeInTheDocument();
  });

  it("stays off the page while the provider has not reported the lease status", () => {
    const { container } = setup({});

    expect(container).toBeEmptyDOMElement();
  });

  function setup(input: {
    sdl?: string;
    leases?: LeaseDto[];
    providers?: ApiProviderList[];
    forwardedPorts?: Record<string, ForwardedPort[]>;
    isLoading?: boolean;
    templateName?: string;
  }) {
    const open = vi.fn();
    const templateGuide = input.templateName ? { templateName: input.templateName, open } : undefined;
    const leaseStatus = input.forwardedPorts ? mock<LeaseStatusDto>({ forwarded_ports: input.forwardedPorts }) : undefined;
    const useLeaseStatuses = vi.fn<typeof DEPENDENCIES.useLeaseStatuses>(items =>
      items.map(() =>
        input.isLoading
          ? mock<ReturnType<typeof DEPENDENCIES.useLeaseStatuses>[number]>({ data: undefined, isLoading: true })
          : mock<ReturnType<typeof DEPENDENCIES.useLeaseStatuses>[number]>({ data: leaseStatus, isLoading: false })
      )
    );

    const leases = input.leases ?? [buildLease({ id: "1", provider: "akash1provider" })];
    const providers = input.providers ?? [mock<ApiProviderList>({ owner: "akash1provider" })];
    const renderSection = (sdl: string) => (
      <DeploymentGettingStarted
        leases={leases}
        providers={providers}
        deploymentManifest={sdl}
        templateGuide={templateGuide}
        dependencies={{ ...DEPENDENCIES, useLeaseStatuses }}
      />
    );
    const { container, rerender } = render(renderSection(input.sdl ?? VM_SDL));

    return { container, useLeaseStatuses, open, rerenderWithSdl: (sdl: string) => rerender(renderSection(sdl)) };
  }

  function buildLease(overrides: { id: string; provider: string; state?: LeaseDto["state"] }): LeaseDto {
    return mock<LeaseDto>({ state: "active", ...overrides });
  }

  function forwardedPort(overrides: Partial<ForwardedPort> = {}): ForwardedPort {
    return { host: "provider.example.com", port: 22, externalPort: 31022, available: 1, ...overrides };
  }
});

function buildSdl(imagesByService: Record<string, string>): string {
  const services = Object.entries(imagesByService)
    .map(([name, image]) => `  ${name}:\n    image: ${image}`)
    .join("\n");
  return `version: "2.0"\nservices:\n${services}\n`;
}
