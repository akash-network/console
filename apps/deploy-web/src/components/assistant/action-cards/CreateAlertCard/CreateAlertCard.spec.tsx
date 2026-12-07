import type { ComponentProps } from "react";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { createProxy } from "@akashnetwork/react-query-proxy";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "bun:test";

import type { AssistantActionOf } from "@src/types/assistant";
import type { ActionCardChromeProps } from "../ActionCardChrome/ActionCardChrome";
import { DeploymentLink } from "../DeploymentLink/DeploymentLink";
import type { ActionCardDecision } from "../useActionCardDecision/useActionCardDecision";
import type { DEPENDENCIES } from "./CreateAlertCard";
import { CreateAlertCard } from "./CreateAlertCard";

import { render, screen, waitFor } from "@testing-library/react";
import { TestContainerProvider } from "@tests/unit/TestContainerProvider";

type Container = ReturnType<typeof DEPENDENCIES.useServices>;
type CreateAlertAction = AssistantActionOf<"create_alert">;

const PRIMARY = { id: "11111111-1111-4111-8111-111111111111", name: "Primary", type: "email", config: { addresses: ["me@example.com"] } };
const TEAM = { id: "22222222-2222-4222-8222-222222222222", name: "Team", type: "email", config: { addresses: ["ops@example.com", "cto@example.com"] } };

describe(CreateAlertCard.name, () => {
  it("creates a new email alert on the first channel, like the deployment settings default", async () => {
    const { chromeProps, decision } = setup({ channels: [PRIMARY, TEAM] });

    await waitFor(() => expect(chromeProps().isConfirmDisabled).toBe(false));
    expect(chromeProps()).toEqual(
      expect.objectContaining({
        title: "Email me when this deployment closes",
        scope: expect.objectContaining({ type: DeploymentLink, props: { dseq: "42", name: "blog" } }),
        tier: "confirm",
        decision,
        rows: [
          { label: "Sends to", value: "me@example.com" },
          { label: "Alert", value: "New" }
        ],
        confirmLabel: "Create alert"
      })
    );
  });

  it("updates the existing alert on its own channel instead of adding another", async () => {
    const { chromeProps, upsertDeploymentAlert, queryClient } = setup({
      channels: [PRIMARY, TEAM],
      existing: { notificationChannelId: TEAM.id, enabled: false, id: "a-1", status: "OK" }
    });

    await waitFor(() => expect(chromeProps().isConfirmDisabled).toBe(false));
    expect(chromeProps().rows).toEqual([
      { label: "Sends to", value: "ops@example.com, cto@example.com" },
      { label: "Alert", value: "Turns your existing alert back on" }
    ]);
    expect(chromeProps().confirmLabel).toBe("Update alert");

    await chromeProps().onConfirm!("");

    expect(upsertDeploymentAlert).toHaveBeenCalledWith({
      dseq: "42",
      data: { alerts: { deploymentClosed: { notificationChannelId: TEAM.id, enabled: true } } }
    });
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["v1", "listDeploymentAlerts", { dseq: "42" }] });
  });

  it("keeps an alert that is already on", async () => {
    const { chromeProps } = setup({ channels: [PRIMARY], existing: { notificationChannelId: PRIMARY.id, enabled: true, id: "a-1", status: "OK" } });

    await waitFor(() => expect(chromeProps().rows).toContainEqual({ label: "Alert", value: "Already on, kept as is" }));
  });

  it("points to the alerts page when no email is set up yet", async () => {
    const { chromeProps } = setup({ channels: [] });

    await waitFor(() => expect(chromeProps().rows).toContainEqual({ label: "Sends to", value: "No email set up" }));
    expect(chromeProps().isConfirmDisabled).toBe(true);
    expect(screen.getByRole("link", { name: "Alerts page" })).toHaveAttribute("href", "/alerts");
  });

  it("waits for the channels before it can be confirmed", () => {
    const { chromeProps } = setup({ channels: [PRIMARY] });

    expect(chromeProps().rows).toContainEqual({ label: "Sends to", value: "Loading…" });
    expect(chromeProps().isConfirmDisabled).toBe(true);
  });

  it("offers nothing on an account without deployment closed alerts", async () => {
    const { chromeProps, listNotificationChannels } = setup({ channels: [PRIMARY], isAvailable: false });

    await waitFor(() => expect(listNotificationChannels).toHaveBeenCalled());
    expect(chromeProps().isConfirmDisabled).toBe(true);
    expect(screen.getByText("Deployment closed alerts aren't available on your account yet.")).toBeInTheDocument();
  });

  it.each([
    { alert: "deployment_balance", dseq: "42", thresholdUsd: 5 },
    { alert: "wallet_balance", dseq: null, thresholdUsd: 10 },
    { alert: "deployment_closed", dseq: null, thresholdUsd: null }
  ])("only summarizes an alert an older API proposed that this card can't set up: %o", async legacyAlert => {
    const { GenericActionCard, ActionCardChrome, listDeploymentAlerts, upsertDeploymentAlert, decision } = setup({
      channels: [PRIMARY],
      action: { type: "create_alert", tier: "confirm", channel: "email", ...legacyAlert } as unknown as CreateAlertAction
    });

    const [genericProps] = GenericActionCard.mock.lastCall!;
    expect(genericProps.action).toEqual({ type: "create_alert", tier: "confirm", channel: "email", ...legacyAlert });
    expect(genericProps.decision).toBe(decision);
    expect(ActionCardChrome).not.toHaveBeenCalled();
    expect(listDeploymentAlerts).not.toHaveBeenCalled();
    expect(upsertDeploymentAlert).not.toHaveBeenCalled();
  });

  function setup(input: {
    channels: (typeof PRIMARY)[];
    existing?: { notificationChannelId: string; enabled: boolean; id: string; status: string };
    isAvailable?: boolean;
    action?: CreateAlertAction;
  }) {
    const useDeploymentName = vi.fn((_dseq: string | null | undefined, _knownName?: string | null): string | null => "blog");
    const listNotificationChannels = vi.fn(async (_input: unknown) => ({
      data: input.channels,
      pagination: { page: 1, limit: 10, total: input.channels.length, totalPages: 1 }
    }));
    const listDeploymentAlerts = vi.fn(async (_input: unknown) => ({ data: { dseq: "42", alerts: { deploymentClosed: input.existing } } }));
    const upsertDeploymentAlert = vi.fn(async (_input: unknown) => ({ data: {} }));
    const api = createProxy({ v1: { listNotificationChannels, listDeploymentAlerts, upsertDeploymentAlert } }) as unknown as Container["api"];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.spyOn(queryClient, "invalidateQueries");
    const ActionCardChrome = vi.fn((props: ActionCardChromeProps) => <>{props.children}</>);
    const GenericActionCard = vi.fn((_props: ComponentProps<typeof DEPENDENCIES.GenericActionCard>) => null);
    const decision = mock<ActionCardDecision>({ status: "pending" });

    render(
      <TestContainerProvider services={{ queryClient: () => queryClient }}>
        <CreateAlertCard
          action={input.action ?? { type: "create_alert", tier: "confirm", alert: "deployment_closed", dseq: "42", channel: "email" }}
          decision={decision}
          dependencies={{
            useDeploymentName,
            useServices: () => Object.assign(mock<Container>(), { api }),
            useQueryClient: () => queryClient,
            useFlag: () => input.isAvailable ?? true,
            ActionCardChrome: ActionCardChrome as unknown as typeof DEPENDENCIES.ActionCardChrome,
            GenericActionCard
          }}
        />
      </TestContainerProvider>
    );

    return {
      chromeProps: () => ActionCardChrome.mock.lastCall![0],
      ActionCardChrome,
      GenericActionCard,
      upsertDeploymentAlert,
      listNotificationChannels,
      listDeploymentAlerts,
      queryClient,
      decision
    };
  }
});
