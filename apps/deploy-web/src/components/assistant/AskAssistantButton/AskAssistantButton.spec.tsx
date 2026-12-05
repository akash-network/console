import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "bun:test";

import type { DEPENDENCIES } from "./AskAssistantButton";
import { AskAssistantButton } from "./AskAssistantButton";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

describe("AskAssistantButton", () => {
  it("opens the assistant about the deployment with the question ready", async () => {
    const { open } = setup({ isEnabled: true });

    await userEvent.click(screen.getByRole("button", { name: "Why no bids?" }));

    expect(open).toHaveBeenCalledWith({ context: { dseq: "42" }, question: "Why isn't my deployment getting any bids?" });
  });

  it("asks the question as it opens when the button says it asks", async () => {
    const { open } = setup({ isEnabled: true, sendsQuestion: true });

    await userEvent.click(screen.getByRole("button", { name: "Why no bids?" }));

    expect(open).toHaveBeenCalledWith({ context: { dseq: "42" }, question: "Why isn't my deployment getting any bids?", sendsQuestion: true });
  });

  it("renders as a small outlined button by default", () => {
    setup({ isEnabled: true });

    expect(screen.getByRole("button", { name: "Why no bids?" })).toHaveClass("h-8", "border");
  });

  it("renders at the size it is given", () => {
    setup({ isEnabled: true, size: "md" });

    expect(screen.getByRole("button", { name: "Why no bids?" })).toHaveClass("h-9");
  });

  it("renders nothing while the assistant is off", () => {
    setup({ isEnabled: false });

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  function setup(input: { isEnabled: boolean; sendsQuestion?: boolean; size?: ComponentProps<typeof AskAssistantButton>["size"] }) {
    const open = vi.fn();
    const dependencies: typeof DEPENDENCIES = {
      useFlag: flag => flag === "user_feedback_loop" && input.isEnabled,
      useAssistantPanel: () => ({ isOpen: false, request: {}, openedAt: 0, open, close: vi.fn() })
    };
    render(
      <AskAssistantButton
        dseq="42"
        question="Why isn't my deployment getting any bids?"
        label="Why no bids?"
        size={input.size}
        sendsQuestion={input.sendsQuestion}
        dependencies={dependencies}
      />
    );
    return { open };
  }
});
