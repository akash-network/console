import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { AssistantActionOf } from "@src/types/assistant";
import type { ActionCardChromeProps } from "../ActionCardChrome/ActionCardChrome";
import type { ActionCardDecision, ActionCardStatus } from "../useActionCardDecision/useActionCardDecision";
import type { DEPENDENCIES } from "./RequestFeatureCard";
import { RequestFeatureCard } from "./RequestFeatureCard";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

type Action = AssistantActionOf<"request_feature">;

const ACTION: Action = { type: "request_feature", tier: "confirm", request: "Console should stop my deployment at night so I only pay for the day." };

describe(RequestFeatureCard.name, () => {
  it("shows the drafted request in an editable box with what is sent along", () => {
    const { chromeProps, decision } = setup({});

    expect(screen.getByRole("textbox", { name: "Request" })).toHaveValue(ACTION.request);
    expect(screen.getByRole("textbox", { name: "Request" })).toBeEnabled();
    expect(screen.getByText(/Sent to the Akash team with the page you're on, without this conversation\./)).toBeInTheDocument();
    expect(chromeProps()).toEqual(
      expect.objectContaining({
        title: "Send a feature request",
        tier: "confirm",
        decision,
        confirmLabel: "Send request",
        successMessage: "Request sent. Thanks, the team reads every one.",
        isConfirmDisabled: false
      })
    );
  });

  it("sends the request as feature request feedback from the page the user is on", async () => {
    const { chromeProps, createFeedback } = setup({});

    await chromeProps().onConfirm!("");

    expect(createFeedback).toHaveBeenCalledWith({
      data: { kind: "general", category: "feature_request", message: ACTION.request, page: "/deployments/42" }
    });
  });

  it("sends the request as the user edited it, without surrounding spaces", async () => {
    const { chromeProps, createFeedback } = setup({});

    await userEvent.clear(screen.getByRole("textbox", { name: "Request" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Request" }), "  Sidekick should read my provider's status page  ");
    await chromeProps().onConfirm!("");

    expect(createFeedback).toHaveBeenCalledWith({
      data: { kind: "general", category: "feature_request", message: "Sidekick should read my provider's status page", page: "/deployments/42" }
    });
  });

  it("can't send an empty request", async () => {
    const { chromeProps } = setup({});

    await userEvent.clear(screen.getByRole("textbox", { name: "Request" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Request" }), "   ");

    expect(chromeProps().isConfirmDisabled).toBe(true);
  });

  it("leaves the page out when there is none", async () => {
    const { chromeProps, createFeedback } = setup({ pathname: null });

    await chromeProps().onConfirm!("");

    expect(createFeedback).toHaveBeenCalledWith({ data: expect.not.objectContaining({ page: expect.anything() }) });
  });

  it.each<ActionCardStatus>(["running", "succeeded", "cancelled"])("locks the request while the card is %s", status => {
    setup({ status });

    expect(screen.getByRole("textbox", { name: "Request" })).toBeDisabled();
  });

  it("lets the user edit the request again after sending failed", () => {
    setup({ status: "failed" });

    expect(screen.getByRole("textbox", { name: "Request" })).toBeEnabled();
  });

  function setup(input: { status?: ActionCardStatus; pathname?: string | null }) {
    const createFeedback = vi.fn(async (_input: unknown) => ({ data: { id: "f-1", createdAt: "2026-11-30T00:00:00.000Z" } }));
    const ActionCardChrome = vi.fn((props: ActionCardChromeProps) => <>{props.children}</>);
    const decision = mock<ActionCardDecision>({ status: input.status ?? "pending" });
    const pathname = input.pathname === undefined ? "/deployments/42" : input.pathname;

    render(
      <RequestFeatureCard
        action={ACTION}
        decision={decision}
        dependencies={{
          useCreateFeedbackMutation: () =>
            mock<ReturnType<typeof DEPENDENCIES.useCreateFeedbackMutation>>({
              mutateAsync: createFeedback as unknown as ReturnType<typeof DEPENDENCIES.useCreateFeedbackMutation>["mutateAsync"]
            }),
          usePathname: () => pathname as ReturnType<typeof DEPENDENCIES.usePathname>,
          ActionCardChrome: ActionCardChrome as unknown as typeof DEPENDENCIES.ActionCardChrome
        }}
      />
    );

    return { chromeProps: () => ActionCardChrome.mock.lastCall![0], createFeedback, decision };
  }
});
