import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { AssistantAction, AssistantActionOf } from "@src/types/assistant";
import type { ActionCardRegistry } from "../actionCardTypes";
import type { ActionCardDecision } from "../useActionCardDecision/useActionCardDecision";
import { ActionCard, DEPENDENCIES } from "./ActionCard";

import { render, screen } from "@testing-library/react";

describe(ActionCard.name, () => {
  it("renders the card registered for the action type with its decision", () => {
    const { registered, useActionCardDecision, decision, GenericActionCard } = setup({ action: { type: "send_manifest_again", tier: "confirm", dseq: "42" } });

    expect(screen.getByText("registered card")).toBeInTheDocument();
    expect(registered).toHaveBeenCalledWith(
      { action: { type: "send_manifest_again", tier: "confirm", dseq: "42" }, decision, continueConversation: undefined },
      expect.anything()
    );
    expect(useActionCardDecision).toHaveBeenCalledWith({ conversationId: "c-1", proposalId: "p-1", actionType: "send_manifest_again" });
    expect(GenericActionCard).not.toHaveBeenCalled();
  });

  it("follows the deployment a Deploy creates, once the card reports it", () => {
    const { useActionCardDecision, followDeployment } = setup({
      action: mock<AssistantActionOf<"create_deployment">>({ type: "create_deployment", tier: "confirm" })
    });

    expect(useActionCardDecision).toHaveBeenCalledWith({ conversationId: "c-1", proposalId: "p-1", actionType: "create_deployment", followDeployment });
  });

  it.each<AssistantAction>([
    mock<AssistantActionOf<"update_deployment">>({ type: "update_deployment", tier: "confirm", dseq: "42" }),
    mock<AssistantActionOf<"close_deployment">>({ type: "close_deployment", tier: "destructive", dseq: "42" }),
    mock<AssistantActionOf<"choose_bid">>({ type: "choose_bid", tier: "confirm", dseq: "42" })
  ])("follows the deployment a $type card acts on", action => {
    const { useActionCardDecision, followDeployment } = setup({ action });

    expect(useActionCardDecision).toHaveBeenCalledWith({ conversationId: "c-1", proposalId: "p-1", actionType: action.type, dseq: "42", followDeployment });
  });

  it("lets the card continue the conversation", () => {
    const continueConversation = vi.fn();
    const { registered } = setup({ action: { type: "send_manifest_again", tier: "confirm", dseq: "42" }, continueConversation });

    expect(registered).toHaveBeenCalledWith(expect.objectContaining({ continueConversation }), expect.anything());
  });

  it("falls back to the generic card for an action without one", () => {
    const action: AssistantAction = { type: "open_in_editor", tier: "deep_link", dseq: "42", templateId: null, sdl: null };
    const { GenericActionCard, decision } = setup({ action });

    expect(screen.getByText("generic card")).toBeInTheDocument();
    expect(GenericActionCard).toHaveBeenCalledWith({ action, decision }, expect.anything());
  });

  function setup(input: { action: AssistantAction; continueConversation?: (message: string) => void }) {
    const decision = mock<ActionCardDecision>({ status: "pending" });
    const useActionCardDecision = vi.fn(() => decision);
    const followDeployment = vi.fn();
    const GenericActionCard = vi.fn(() => <p>generic card</p>);
    const registered = vi.fn(() => <p>registered card</p>);
    const registry: ActionCardRegistry = { send_manifest_again: registered };

    render(
      <ActionCard
        conversationId="c-1"
        proposalId="p-1"
        action={input.action}
        registry={registry}
        continueConversation={input.continueConversation}
        dependencies={{ ...DEPENDENCIES, useActionCardDecision, useFollowDeployment: () => followDeployment, GenericActionCard }}
      />
    );

    return { decision, useActionCardDecision, followDeployment, GenericActionCard, registered };
  }
});
