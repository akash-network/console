import type { PropsWithChildren } from "react";
import type { ReadonlyURLSearchParams } from "next/navigation";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DEPENDENCIES as RESERVATION_DEPENDENCIES, ReservationDeploy } from "@src/components/reservations/ReservationDeployContext";
import { ReservationDeployProvider, useRequestedReservation, useReservationDeploy } from "@src/components/reservations/ReservationDeployContext";
import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { TemplateOutputSummaryWithCategory } from "@src/queries/useTemplateQuery";
import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import type { ListedDeploymentDto } from "@src/types/deployment";
import type { Project } from "@src/types/project";
import { UrlService } from "@src/utils/urlUtils";
import type { LastConfiguration } from "../useLastConfiguration/useLastConfiguration";
import { DEPENDENCIES, NewDeploymentPage } from "./NewDeploymentPage";

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MockComponents } from "@tests/unit/mocks";
import { TestContainerProvider } from "@tests/unit/TestContainerProvider";

describe(NewDeploymentPage.name, () => {
  it("targets the project the page was opened for", () => {
    const { useDeployTarget } = setup({ requestedProjectId: "project-1" });

    expect(useDeployTarget).toHaveBeenCalledWith({ requestedProjectId: "project-1" });
  });

  it("leads back to the project a deployment is started in", () => {
    setup({ targetProject: mock<Project>({ id: "project-1", name: "storefront" }) });

    expect(screen.getByRole("link", { name: "Back to storefront" })).toHaveAttribute("href", UrlService.project("project-1"));
  });

  it("leads back to the deployments without a project to return to", () => {
    setup({});

    expect(screen.getByRole("link", { name: "Back to deployments" })).toHaveAttribute("href", UrlService.deploymentList());
  });

  it("remembers a changed project and keeps it in the address", async () => {
    const { chooseProject, replace } = setup({});

    await userEvent.click(screen.getByRole("button", { name: "choose project-2" }));

    expect(chooseProject).toHaveBeenCalledWith("project-2");
    expect(replace).toHaveBeenCalledWith(UrlService.newDeployment({ projectId: "project-2" }));
  });

  it("renders the picker inside the retired-builder redirect", () => {
    const { LegacyBuilderRedirect } = setup({});

    expect(LegacyBuilderRedirect).toHaveBeenCalled();
    expect(screen.getByRole("heading", { level: 1, name: "What do you want to deploy?" })).toBeInTheDocument();
  });

  it("gives the page its own title and canonical url", () => {
    const { CustomNextSeo } = setup({});

    expect(CustomNextSeo).toHaveBeenCalledWith(
      expect.objectContaining({ title: "New Deployment", url: expect.stringMatching(/\/new-deployment$/) }),
      expect.anything()
    );
  });

  it("links back to the deployments list", () => {
    setup({});

    expect(screen.getByRole("link", { name: "Back to deployments" })).toHaveAttribute("href", UrlService.deploymentList());
  });

  it("offers an SDL import and the agent setup to everyone", () => {
    const { ImportSdlButton, AgentModePanel } = setup({});

    expect(ImportSdlButton).toHaveBeenCalled();
    expect(AgentModePanel).toHaveBeenCalled();
  });

  it("offers to pick up the last configuration, filed into the project the page targets", () => {
    const lastConfiguration = aLastConfiguration();
    const { LastConfigurationCard } = setup({ lastConfiguration, targetProject: mock<Project>({ id: "project-1", name: "storefront" }) });

    expect(screen.getByRole("region", { name: "Pick up where you left off" })).toBeInTheDocument();
    expect(LastConfigurationCard).toHaveBeenCalledWith({ ...lastConfiguration, targetProjectId: "project-1" }, expect.anything());
    expect(screen.getByText(/^Redeploy a previous configuration, start from scratch, or pick a template\./)).toBeInTheDocument();
  });

  it("leaves the project to the last configuration when the page targets none", () => {
    const lastConfiguration = aLastConfiguration();
    const { LastConfigurationCard } = setup({ lastConfiguration });

    expect(LastConfigurationCard).toHaveBeenCalledWith({ ...lastConfiguration, targetProjectId: undefined }, expect.anything());
  });

  it("hides the last configuration and stops offering a redeploy when there is none", () => {
    const { LastConfigurationCard } = setup({ lastConfiguration: null });

    expect(screen.queryByRole("region", { name: "Pick up where you left off" })).not.toBeInTheDocument();
    expect(LastConfigurationCard).not.toHaveBeenCalled();
    expect(screen.getByText("Start from scratch or pick a template. Everything is editable in the next step.")).toBeInTheDocument();
  });

  it("describes each way to start from scratch next to a preview of it", () => {
    setup({});

    expect(screen.getByRole("button", { name: "Bring your own container" })).toHaveAccessibleDescription(
      "Run any Docker image from any registry. Configure ports, variables, and resources."
    );
    expect(screen.getByRole("button", { name: "Spin up a Linux machine" })).toHaveAccessibleDescription(
      "A clean Linux server with SSH access. Choose Ubuntu, CentOS Stream, Debian, or SuSE Leap."
    );
    expect(screen.getByText("deploy.yaml")).toBeInTheDocument();
    expect(screen.getByText("ssh")).toBeInTheDocument();
  });

  it("starts a blank configure screen for your own container", async () => {
    const { push, analyticsService } = setup({});

    await userEvent.click(screen.getByRole("button", { name: "Bring your own container" }));

    expect(push).toHaveBeenCalledWith(UrlService.configureDeployment({}));
    expect(analyticsService.track).toHaveBeenCalledWith("run_custom_container_btn_clk", "Amplitude");
  });

  it("starts configure on a linux machine with ssh", async () => {
    const { push, analyticsService } = setup({});

    await userEvent.click(screen.getByRole("button", { name: "Spin up a Linux machine" }));

    expect(push).toHaveBeenCalledWith(UrlService.configureDeployment({ vm: true }));
    expect(analyticsService.track).toHaveBeenCalledWith("launch_container_vm_btn_clk", "Amplitude");
  });

  it("offers enterprises to reserve capacity beside starting from scratch, and opens the quote request from there", async () => {
    const { GpuQuoteRequestFlow, ReserveCapacityCard } = setup({});

    expect(screen.getByRole("region", { name: "For enterprises" })).toContainElement(screen.getByText("Reserve capacity"));
    expect(screen.getByRole("region", { name: "Start from scratch" })).toContainElement(screen.getByRole("button", { name: "Spin up a Linux machine" }));
    expect(screen.getByRole("button", { name: "Spin up a Linux machine" }).parentElement?.children).toHaveLength(2);
    expect(GpuQuoteRequestFlow).not.toHaveBeenCalled();

    act(() => ReserveCapacityCard.mock.lastCall![0].onRequestQuote());

    expect(screen.getByText("GPU quote request")).toBeInTheDocument();
    expect(GpuQuoteRequestFlow).toHaveBeenLastCalledWith(expect.objectContaining({ source: "reserve_capacity" }), expect.anything());
  });

  describe("when git deployments are on", () => {
    it("offers to deploy a git repository first among the ways to start from scratch, next to a preview of it", () => {
      setup({ isGitDeploymentsEnabled: true });

      const gitRepositoryCard = screen.getByRole("button", { name: "Deploy a Git repository" });
      expect(gitRepositoryCard).toHaveAccessibleDescription("Connect a GitHub repository. Console builds it, deploys it, and redeploys on every push.");
      expect(gitRepositoryCard.parentElement?.firstElementChild).toBe(gitRepositoryCard);
      expect(screen.getByText("git")).toBeInTheDocument();
      expect(screen.getByText("git push origin main")).toBeInTheDocument();
    });

    it("lays the three ways to start and reserve capacity out two by two, under one heading", () => {
      setup({ isGitDeploymentsEnabled: true });

      const startCards = screen.getByRole("button", { name: "Deploy a Git repository" }).parentElement as HTMLElement;
      expect(startCards).toHaveClass("grid", "grid-cols-1", "gap-4", "md:grid-cols-2");
      expect(startCards.children).toHaveLength(4);
      expect(startCards.lastElementChild).toHaveTextContent("Reserve capacity");
      expect(screen.getAllByText("Reserve capacity")).toHaveLength(1);
      expect(screen.getByRole("region", { name: "Start from scratch" })).toContainElement(startCards);
      expect(screen.queryByRole("region", { name: "For enterprises" })).not.toBeInTheDocument();
    });

    it("opens the quote request from reserve capacity when it sits among the ways to start", () => {
      const { GpuQuoteRequestFlow, ReserveCapacityCard } = setup({ isGitDeploymentsEnabled: true });

      act(() => ReserveCapacityCard.mock.lastCall![0].onRequestQuote());

      expect(GpuQuoteRequestFlow).toHaveBeenLastCalledWith(expect.objectContaining({ source: "reserve_capacity" }), expect.anything());
    });

    it("starts importing a git repository into the project the page targets", async () => {
      const { push } = setup({ isGitDeploymentsEnabled: true, targetProject: mock<Project>({ id: "project-1", name: "storefront" }) });

      await userEvent.click(screen.getByRole("button", { name: "Deploy a Git repository" }));

      expect(push).toHaveBeenCalledWith(UrlService.importApp({ projectId: "project-1" }));
    });

    it("starts importing a git repository outside any project when the page targets none", async () => {
      const { push } = setup({ isGitDeploymentsEnabled: true });

      await userEvent.click(screen.getByRole("button", { name: "Deploy a Git repository" }));

      expect(push).toHaveBeenCalledWith(UrlService.importApp());
    });
  });

  it("offers no git repository to deploy while git deployments are off", () => {
    setup({});

    expect(screen.queryByRole("button", { name: "Deploy a Git repository" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bring your own container" }).parentElement).toHaveClass("grid", "grid-cols-1", "gap-4", "md:grid-cols-2");
  });

  it("closes the quote request when it asks to", () => {
    const { GpuQuoteRequestFlow, ReserveCapacityCard } = setup({});
    act(() => ReserveCapacityCard.mock.lastCall![0].onRequestQuote());

    act(() => GpuQuoteRequestFlow.mock.lastCall![0].onClose());

    expect(screen.queryByText("GPU quote request")).not.toBeInTheDocument();
  });

  it("shows six popular templates, promoted first, badging the popular ones", () => {
    const templates = [
      template("plain-1"),
      template("plain-2"),
      template("popular", ["popular"]),
      template("recommended", ["recommended"]),
      template("plain-3"),
      template("plain-4"),
      template("plain-5")
    ];
    const { TemplateCard } = setup({ templates });

    const shown = TemplateCard.mock.calls.map(([props]) => [props.template.id, props.isPopular]);
    expect(shown).toEqual([
      ["recommended", false],
      ["popular", true],
      ["plain-1", false],
      ["plain-2", false],
      ["plain-3", false],
      ["plain-4", false]
    ]);
  });

  it("keeps the hello world template and the full gallery one click away", () => {
    setup({});

    expect(screen.getByRole("link", { name: "Try hello world" })).toHaveAttribute("href", UrlService.configureDeployment({ templateId: "hello-world" }));
    expect(screen.getByRole("link", { name: "View all templates" })).toHaveAttribute("href", UrlService.templates());
  });

  it("holds the template grid's place while the templates load", () => {
    const { Skeleton, Layout } = setup({ isLoadingTemplates: true, templates: [] });

    expect(Skeleton).toHaveBeenCalledTimes(6);
    expect(Layout).toHaveBeenCalledWith(expect.objectContaining({ isLoading: true }), expect.anything());
  });

  it("drops the placeholders once templates are shown", () => {
    const { Skeleton } = setup({ isLoadingTemplates: true, templates: [template("comfy")] });

    expect(Skeleton).not.toHaveBeenCalled();
  });

  it("shows no placeholders when the templates could not be loaded", () => {
    const { Skeleton, Layout } = setup({ isLoadingTemplates: false, templates: [] });

    expect(Skeleton).not.toHaveBeenCalled();
    expect(Layout).toHaveBeenCalledWith(expect.objectContaining({ isLoading: false }), expect.anything());
  });

  describe("on a reservation", () => {
    it("says which reservation it deploys to and that Deploy asks its provider for a bid, paid as usual for now", () => {
      setup({ reservationDeploy: aReservationDeploy() });

      expect(screen.getByText("8× H100 reservation").parentElement).toHaveTextContent("On your 8× H100 reservation");
      expect(screen.queryByText(/Deploying to/)).not.toBeInTheDocument();
      expect(screen.getByText(/Deploy asks your reservation's provider for a bid, and pays as usual until reservation billing is live\./)).toBeInTheDocument();
      expect(screen.queryByText(/Everything runs on your reserved GPUs/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Everything is editable in the next step\./)).not.toBeInTheDocument();
    });

    it("shows the reservation card in place of reserve capacity", () => {
      const reservationDeploy = aReservationDeploy();
      const { ReservationCapacityCard, ReserveCapacityCard } = setup({ reservationDeploy, isGitDeploymentsEnabled: true });

      expect(screen.getByRole("region", { name: "Your reservation" })).toContainElement(screen.getByText("Reservation capacity"));
      expect(ReservationCapacityCard).toHaveBeenCalledWith(
        { reservationId: "r1", providers: reservationDeploy.providers, onRequestCapacity: expect.any(Function) },
        expect.anything()
      );
      expect(ReserveCapacityCard).not.toHaveBeenCalled();
    });

    it("opens the capacity request flow from the reservation card", () => {
      const { ReservationCapacityCard, GpuQuoteRequestFlow } = setup({ reservationDeploy: aReservationDeploy() });

      act(() => ReservationCapacityCard.mock.lastCall![0].onRequestCapacity());

      expect(GpuQuoteRequestFlow).toHaveBeenCalledWith(expect.objectContaining({ source: "reserve_capacity" }), expect.anything());
    });

    it("carries the reservation into configure", async () => {
      const { push } = setup({ reservationDeploy: aReservationDeploy() });

      await userEvent.click(screen.getByRole("button", { name: "Bring your own container" }));
      expect(push).toHaveBeenLastCalledWith(UrlService.configureDeployment({ reservation: "r1" }));

      await userEvent.click(screen.getByRole("button", { name: "Spin up a Linux machine" }));
      expect(push).toHaveBeenLastCalledWith(UrlService.configureDeployment({ vm: true, reservation: "r1" }));
    });

    it("hides the Git repository card, which can't deploy on a reservation", () => {
      setup({ reservationDeploy: aReservationDeploy(), requestedReservation: { id: "r1", isPending: false }, isGitDeploymentsEnabled: true });

      expect(screen.queryByRole("button", { name: "Deploy a Git repository" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Bring your own container" })).toBeInTheDocument();
    });

    it("carries the reservation into configure while it is still loading", async () => {
      const { push } = setup({ requestedReservation: { id: "r1", isPending: true } });

      await userEvent.click(screen.getByRole("button", { name: "Bring your own container" }));
      expect(push).toHaveBeenLastCalledWith(UrlService.configureDeployment({ reservation: "r1" }));

      await userEvent.click(screen.getByRole("button", { name: "Spin up a Linux machine" }));
      expect(push).toHaveBeenLastCalledWith(UrlService.configureDeployment({ vm: true, reservation: "r1" }));
    });

    it("carries the reservation through hello world, the templates, Import SDL and a project change", async () => {
      const { TemplateCard, ImportSdlButton, replace } = setup({ reservationDeploy: aReservationDeploy(), templates: [template("llm")] });

      expect(screen.getByRole("link", { name: "Try hello world" })).toHaveAttribute(
        "href",
        UrlService.configureDeployment({ templateId: "hello-world", reservation: "r1" })
      );
      expect(TemplateCard.mock.lastCall![0].reservationId).toBe("r1");
      expect(screen.getByRole("link", { name: "View all templates" })).toHaveAttribute("href", UrlService.templates(null, "", { reservation: "r1" }));
      expect(ImportSdlButton.mock.lastCall![0].configureUrl?.("draft-1")).toBe(UrlService.configureDeployment({ draftId: "draft-1", reservation: "r1" }));

      await userEvent.click(screen.getByRole("button", { name: "choose project-2" }));
      expect(replace).toHaveBeenCalledWith(UrlService.newDeployment({ projectId: "project-2", reservation: "r1" }));
    });

    it("leaves every link as it is without a reservation", () => {
      const { TemplateCard, ImportSdlButton } = setup({ templates: [template("llm")] });

      expect(TemplateCard.mock.lastCall![0].reservationId).toBeUndefined();
      expect(ImportSdlButton.mock.lastCall![0].configureUrl).toBeUndefined();
    });

    it("badges each template with how it fits the reservation", () => {
      const gpuTemplate = { ...template("llm"), hardware: { cpu: 8, memoryBytes: 1, storageBytes: 1, gpu: { units: 2, models: ["h100"] } } };
      const { TemplateCard } = setup({ reservationDeploy: aReservationDeploy(), templates: [gpuTemplate] });

      render(<>{TemplateCard.mock.lastCall![0].badge}</>);
      expect(screen.getByText("Fits your reservation · 8 H100 free")).toBeInTheDocument();
    });

    it("fits a template against each reserved provider on its own", () => {
      const gpuTemplate = { ...template("llm"), hardware: { cpu: 8, memoryBytes: 1, storageBytes: 1, gpu: { units: 10, models: ["h100"] } } };
      const reservationDeploy = aReservationDeploy();
      const twoProviders = {
        ...reservationDeploy,
        providers: [...reservationDeploy.providers, { ...reservationDeploy.providers[0], address: "akash1second" }]
      };
      const { TemplateCard } = setup({ reservationDeploy: twoProviders, templates: [gpuTemplate] });

      render(<>{TemplateCard.mock.lastCall![0].badge}</>);
      expect(screen.getByText("Needs 10 GPUs · more than your reservation has free")).toBeInTheDocument();
    });

    it("leaves a template unbadged when its hardware is unknown", () => {
      const { TemplateCard } = setup({ reservationDeploy: aReservationDeploy(), templates: [template("llm")] });

      expect(TemplateCard.mock.lastCall![0].badge).toBeFalsy();
    });

    it("leaves templates unbadged and shows no reservation without one", () => {
      const { TemplateCard } = setup({ templates: [template("llm")] });

      expect(TemplateCard.mock.lastCall![0].badge).toBeUndefined();
      expect(screen.queryByRole("region", { name: "Your reservation" })).not.toBeInTheDocument();
      expect(screen.queryByText(/reservation$/)).not.toBeInTheDocument();
    });
  });

  describe("with the reservations flag off", () => {
    it("renders exactly what it renders without the reservation provider, even for a team with an active reservation named in the URL", () => {
      const withoutProvider = withoutReactIds(setup({ isGitDeploymentsEnabled: true, templates: [template("llm")] }).container.innerHTML);
      const flagOff = setup({ isGitDeploymentsEnabled: true, templates: [template("llm")], reservationsProvider: { isFlagOn: false } });

      expect(withoutReactIds(flagOff.container.innerHTML)).toBe(withoutProvider);
      expect(flagOff.ReserveCapacityCard).toHaveBeenCalled();
      expect(flagOff.ReservationCapacityCard).not.toHaveBeenCalled();
      expect(flagOff.TemplateCard.mock.lastCall![0].badge).toBeUndefined();
    });

    it("switches to the reservation once the flag is on, through the same provider", () => {
      const { ReservationCapacityCard, ReserveCapacityCard } = setup({ isGitDeploymentsEnabled: true, reservationsProvider: { isFlagOn: true } });

      expect(ReservationCapacityCard).toHaveBeenCalled();
      expect(ReserveCapacityCard).not.toHaveBeenCalled();
    });
  });

  describe("with a reservation link the member can't load", () => {
    it("warns that the deployment runs on the open market, and why", () => {
      const { ReservationCapacityCard } = setup({ reservationsProvider: { isFlagOn: true, isDeniedToRole: true } });

      expect(screen.getByRole("alert")).toHaveTextContent("This deployment won't run on the reservation and will be paid as a normal deployment.");
      expect(screen.getByRole("alert")).toHaveTextContent("Only owners, admins and billing members can see the team's reservations.");
      expect(ReservationCapacityCard).not.toHaveBeenCalled();
    });

    it("carries the reservation into configure so the warning stays there", async () => {
      const { push } = setup({ reservationsProvider: { isFlagOn: true, isDeniedToRole: true } });

      await userEvent.click(screen.getByRole("button", { name: "Bring your own container" }));
      expect(push).toHaveBeenLastCalledWith(UrlService.configureDeployment({ reservation: ACTIVE_RESERVATION.id }));
    });

    it("shows no warning with the reservations flag off", () => {
      setup({ reservationsProvider: { isFlagOn: false, isDeniedToRole: true } });

      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });

  /** React numbers useId values per render, so two renders in one test differ only there. */
  function withoutReactIds(html: string) {
    return html.replace(/:r\w+:/g, ":id:");
  }

  function aReservationDeploy(): ReservationDeploy {
    return {
      reservation: {
        id: "r1",
        providerAddress: "akash1first",
        gpuModel: "H100",
        gpuCount: 8,
        startsAt: "2027-01-01",
        endsAt: "2027-12-31",
        monthlyFeeCents: 100
      },
      providers: [{ reservationId: "r1", address: "akash1first", gpuModel: "H100", reserved: 8, free: 8, features: [] }],
      chosenAddress: undefined,
      chooseProvider: vi.fn()
    };
  }

  function template(id: string, tags?: string[]): TemplateOutputSummaryWithCategory {
    return { id, name: id, summary: "", deploy: "", logoUrl: null, category: "General", tags };
  }

  function aLastConfiguration(): LastConfiguration {
    return { deployment: mock<ListedDeploymentDto>({ dseq: "100" }), definition: { sdl: "sdl", name: "acme", source: "api" } };
  }

  function setup(input: {
    templates?: TemplateOutputSummaryWithCategory[];
    isLoadingTemplates?: boolean;
    requestedProjectId?: string;
    targetProject?: Project;
    lastConfiguration?: LastConfiguration | null;
    isGitDeploymentsEnabled?: boolean;
    reservationDeploy?: ReservationDeploy;
    requestedReservation?: { id: string; isPending: boolean };
    reservationsProvider?: { isFlagOn: boolean; isDeniedToRole?: boolean };
  }) {
    const push = vi.fn();
    const replace = vi.fn();
    const chooseProject = vi.fn();
    const searchParams = mock<ReadonlyURLSearchParams>();
    searchParams.get.mockImplementation(key => (key === "projectId" ? input.requestedProjectId ?? null : null));
    const useDeployTarget = vi.fn<typeof DEPENDENCIES.useDeployTarget>(() =>
      mock<ReturnType<typeof DEPENDENCIES.useDeployTarget>>({ project: input.targetProject, chooseProject })
    );
    const DeployTargetChip = vi.fn<typeof DEPENDENCIES.DeployTargetChip>(({ onChoose }) => (
      <button type="button" onClick={() => onChoose("project-2")}>
        choose project-2
      </button>
    ));
    const analyticsService = mock<AnalyticsService>();
    const router = mock<ReturnType<typeof DEPENDENCIES.useRouter>>({ push, replace });
    const templatesResult = { isLoading: input.isLoadingTemplates ?? false, categories: [], templates: input.templates ?? [] };
    const Layout = vi.fn(({ children }: PropsWithChildren) => <div>{children}</div>);
    const LegacyBuilderRedirect = vi.fn(({ children }: PropsWithChildren) => <>{children}</>);
    const AgentModePanel = vi.fn(() => null);
    const ImportSdlButton = vi.fn<typeof DEPENDENCIES.ImportSdlButton>(() => null);
    const LastConfigurationCard = vi.fn<typeof DEPENDENCIES.LastConfigurationCard>(() => null);
    const TemplateCard = vi.fn<typeof DEPENDENCIES.TemplateCard>(() => null);
    const Skeleton = vi.fn<typeof DEPENDENCIES.Skeleton>(() => <div />);
    const GpuQuoteRequestFlow = vi.fn<typeof DEPENDENCIES.GpuQuoteRequestFlow>(() => <div>GPU quote request</div>);
    const ReserveCapacityCard = vi.fn<typeof DEPENDENCIES.ReserveCapacityCard>(() => <div>Reserve capacity</div>);
    const ReservationCapacityCard = vi.fn<typeof DEPENDENCIES.ReservationCapacityCard>(() => <div>Reservation capacity</div>);
    const dependencies = MockComponents(DEPENDENCIES, {
      useRouter: () => router,
      useTemplates: () => templatesResult,
      useSearchParams: () => searchParams,
      useDeployTarget,
      useLastConfiguration: () => input.lastConfiguration ?? null,
      DeployTargetChip,
      Layout: Layout as never,
      LegacyBuilderRedirect,
      AgentModePanel,
      ImportSdlButton,
      LastConfigurationCard,
      StartFromScratchCard: DEPENDENCIES.StartFromScratchCard,
      TemplateCard,
      Skeleton,
      GpuQuoteRequestFlow,
      ReserveCapacityCard,
      ReservationCapacityCard,
      ReservationUnavailableNotice: DEPENDENCIES.ReservationUnavailableNotice,
      useReservationDeploy: input.reservationsProvider ? useReservationDeploy : () => input.reservationDeploy ?? null,
      useRequestedReservation: input.reservationsProvider
        ? useRequestedReservation
        : () => input.requestedReservation ?? (input.reservationDeploy ? { id: input.reservationDeploy.reservation.id, isPending: false } : null),
      useFlag: flag => flag === "git_deployments" && !!input.isGitDeploymentsEnabled
    });

    const page = <NewDeploymentPage dependencies={dependencies} />;
    const reservationDependencies: typeof RESERVATION_DEPENDENCIES = {
      useFlag: flag => flag === "reservations" && !!input.reservationsProvider?.isFlagOn,
      useActiveOrganization: () => mock<ReturnType<typeof RESERVATION_DEPENDENCIES.useActiveOrganization>>({ isError: false }),
      useRequestedReservationId: () => ACTIVE_RESERVATION.id,
      useDraftId: () => undefined,
      useTeamReservationsQuery: () =>
        mock<ReturnType<typeof RESERVATION_DEPENDENCIES.useTeamReservationsQuery>>({
          data: input.reservationsProvider?.isDeniedToRole ? undefined : [ACTIVE_RESERVATION],
          isError: false,
          isDeniedToRole: !!input.reservationsProvider?.isDeniedToRole
        }),
      useNow: () => new Date("2027-06-01T00:00:00.000Z")
    };
    const { container } = render(
      <TestContainerProvider services={{ analyticsService: () => analyticsService }}>
        {input.reservationsProvider ? <ReservationDeployProvider dependencies={reservationDependencies}>{page}</ReservationDeployProvider> : page}
      </TestContainerProvider>
    );

    return {
      container,
      push,
      replace,
      chooseProject,
      useDeployTarget,
      analyticsService,
      Layout,
      LegacyBuilderRedirect,
      AgentModePanel,
      ImportSdlButton,
      LastConfigurationCard,
      TemplateCard,
      Skeleton,
      GpuQuoteRequestFlow,
      ReserveCapacityCard,
      ReservationCapacityCard,
      CustomNextSeo: dependencies.CustomNextSeo
    };
  }
});

const ACTIVE_RESERVATION: TeamReservation = {
  id: "r1",
  providerAddress: "akash1first",
  gpuModel: "H100",
  gpuCount: 8,
  startsAt: "2027-01-01",
  endsAt: "2027-12-31",
  monthlyFeeCents: 100
};
