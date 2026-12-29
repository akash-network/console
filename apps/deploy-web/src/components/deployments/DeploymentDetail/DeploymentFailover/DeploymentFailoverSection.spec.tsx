import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DeploymentFailover, DeploymentFailoverMoves } from "@src/types/deployment-failover";
import { DEPENDENCIES, DeploymentFailoverSection } from "./DeploymentFailoverSection";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildDeploymentFailover, buildDeploymentFailoverMove } from "@tests/seeders/deploymentFailover";
import { MockComponents } from "@tests/unit/mocks";

const SWITCH_NAME = "Move to another provider if this one fails";

describe(DeploymentFailoverSection.name, () => {
  it("shows nothing and asks for nothing while the flag is off", () => {
    const { container, useDeploymentFailoverQuery, useDeploymentFailoverMovesQuery } = setup({ isFlagOn: false });

    expect(container).toBeEmptyDOMElement();
    expect(useDeploymentFailoverQuery).toHaveBeenCalledWith("123", { enabled: false });
    expect(useDeploymentFailoverMovesQuery).toHaveBeenCalledWith("123", { enabled: false });
  });

  it("shows nothing for a deployment failover doesn't cover", () => {
    const { container } = setup({ failover: null, error: new ApiError(404, {}, "GET") });

    expect(container).toBeEmptyDOMElement();
  });

  it("holds the place of the section while it loads", () => {
    setup({ failover: null });

    expect(screen.getByRole("status", { name: "Loading failover" })).toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("offers another try when failover can't be loaded", async () => {
    const { user, refetch } = setup({ failover: null, error: new ApiError(500, {}, "GET") });

    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(refetch).toHaveBeenCalled();
  });

  it("says in plain words that a move restarts the deployment and can cost up to 25% more", () => {
    setup({});

    expect(screen.getByRole("switch", { name: SWITCH_NAME })).not.toBeChecked();
    expect(screen.getByText(/It restarts there and can cost up to 25% more/)).toBeInTheDocument();
    expect(screen.queryByText(/stored data/)).not.toBeInTheDocument();
  });

  it("says when stored data is lost", () => {
    setup({ failover: { storesData: true } });

    expect(screen.getByText(/the deployment starts again without that data/)).toBeInTheDocument();
  });

  it.each([true, false])("saves the switch turned to %s", async isOn => {
    const { user, updateFailover } = setup({ failover: { isEnabled: !isOn } });

    await user.click(screen.getByRole("switch", { name: SWITCH_NAME }));

    expect(updateFailover).toHaveBeenCalledWith({ dseq: "123", data: { isEnabled: isOn } }, expect.anything());
  });

  it("shows the requested state and locks the switch while it saves", () => {
    setup({ failover: { isEnabled: false }, pending: true });

    expect(screen.getByRole("switch")).toBeChecked();
    expect(screen.getByRole("switch")).toBeDisabled();
  });

  it.each([
    { isOn: true, title: "Couldn't turn failover on" },
    { isOn: false, title: "Couldn't turn failover off" }
  ])("gives the api's reason when the switch can't be saved: $title", async ({ isOn, title }) => {
    const { user, updateFailover, enqueueSnackbar } = setup({ failover: { isEnabled: !isOn } });
    updateFailover.mockImplementation((input, options) =>
      options?.onError?.(new ApiError(409, { message: "This deployment is closed" }, "PUT"), input, undefined)
    );

    await user.click(screen.getByRole("switch"));

    expect(enqueueSnackbar).toHaveBeenCalledWith(
      expect.objectContaining({ props: expect.objectContaining({ title, subTitle: "This deployment is closed" }) }),
      {
        variant: "error"
      }
    );
  });

  it("points a trial user at adding credits", () => {
    setup({ failover: { eligibility: "trial" } });

    expect(screen.getByRole("link", { name: "Add credits" })).toHaveAttribute("href", "/billing?openPayment=true");
    expect(screen.getByRole("switch")).toBeDisabled();
  });

  it.each([
    { eligibility: "reservation" as const, reason: /tied to one provider/ },
    { eligibility: "no_definition" as const, reason: /doesn't have this deployment's configuration/ }
  ])("says why failover isn't available: $eligibility", ({ eligibility, reason }) => {
    setup({ failover: { eligibility } });

    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(screen.getByRole("switch")).toBeDisabled();
  });

  it("still lets an owner turn failover off when it is no longer available", () => {
    setup({ failover: { eligibility: "trial", isEnabled: true } });

    expect(screen.getByRole("switch")).toBeEnabled();
  });

  it("keeps the switch and the move from someone who only reads the deployment", () => {
    setup({ canManage: false, moves: { canMoveWithoutData: true } });

    expect(screen.getByRole("switch")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Move without data" })).not.toBeInTheDocument();
  });

  it("opens a confirmation before moving without the data", async () => {
    const { user, dependencies } = setup({ moves: { canMoveWithoutData: true } });
    expect(dependencies.MoveWithoutDataDialog).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Move without data" }));

    expect(vi.mocked(dependencies.MoveWithoutDataDialog).mock.lastCall?.[0]).toMatchObject({ dseq: "123" });
  });

  it("doesn't offer to move without data when nothing is held back", () => {
    setup({});

    expect(screen.queryByRole("button", { name: "Move without data" })).not.toBeInTheDocument();
  });

  it("lists the domains and the moves", () => {
    const domains = [{ domain: "app.example.com", isUpdatedByConsole: true }];
    const moves = [buildDeploymentFailoverMove()];
    const { dependencies } = setup({ failover: { domains }, moves: { moves } });

    expect(vi.mocked(dependencies.FailoverDomains).mock.lastCall?.[0]).toMatchObject({ domains });
    expect(vi.mocked(dependencies.FailoverMoveList).mock.lastCall?.[0]).toMatchObject({ moves });
  });

  it("leaves both lists out when they would be empty", () => {
    const { dependencies } = setup({});

    expect(dependencies.FailoverDomains).not.toHaveBeenCalled();
    expect(dependencies.FailoverMoveList).not.toHaveBeenCalled();
  });

  it("keeps only the past moves of a closed deployment", () => {
    const { dependencies } = setup({ failover: { eligibility: "closed" }, moves: { moves: [buildDeploymentFailoverMove({ status: "moved" })] } });

    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(dependencies.FailoverMoveList).toHaveBeenCalled();
  });

  it("shows nothing for a closed deployment that never moved", () => {
    const { container } = setup({ failover: { eligibility: "closed" } });

    expect(container).toBeEmptyDOMElement();
  });

  function setup(input: {
    isFlagOn?: boolean;
    failover?: Partial<DeploymentFailover> | null;
    error?: Error;
    moves?: Partial<DeploymentFailoverMoves>;
    canManage?: boolean;
    pending?: boolean;
  }) {
    const updateFailover = vi.fn<ReturnType<typeof DEPENDENCIES.useUpdateDeploymentFailoverMutation>["mutate"]>();
    const enqueueSnackbar = vi.fn();
    const refetch = vi.fn();
    const failover = input.failover === null ? undefined : buildDeploymentFailover(input.failover);
    const useDeploymentFailoverQuery = vi.fn<typeof DEPENDENCIES.useDeploymentFailoverQuery>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useDeploymentFailoverQuery>>(), {
        data: input.isFlagOn === false ? undefined : failover,
        error: input.error ?? null,
        isError: !!input.error,
        refetch
      })
    );
    const useDeploymentFailoverMovesQuery = vi.fn<typeof DEPENDENCIES.useDeploymentFailoverMovesQuery>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useDeploymentFailoverMovesQuery>>(), {
        data: failover && { canMoveWithoutData: false, moves: [], ...input.moves }
      })
    );
    const dependencies = MockComponents(DEPENDENCIES, {
      useFlag: flag => flag === "deployment_failover" && (input.isFlagOn ?? true),
      useDeploymentFailoverQuery,
      useDeploymentFailoverMovesQuery,
      useUpdateDeploymentFailoverMutation: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useUpdateDeploymentFailoverMutation>>(), {
          mutate: updateFailover,
          isPending: !!input.pending,
          variables: input.pending ? { dseq: "123", data: { isEnabled: true } } : undefined
        }),
      useSnackbar: () => mock<ReturnType<typeof DEPENDENCIES.useSnackbar>>({ enqueueSnackbar })
    });
    const { container } = render(<DeploymentFailoverSection dseq="123" canManage={input.canManage ?? true} dependencies={dependencies} />);

    return {
      user: userEvent.setup(),
      container,
      dependencies,
      updateFailover,
      enqueueSnackbar,
      refetch,
      useDeploymentFailoverQuery,
      useDeploymentFailoverMovesQuery
    };
  }
});
