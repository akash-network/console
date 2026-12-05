import { describe, expect, it } from "bun:test";

import type { AssistantAction, AssistantStreamEvent } from "@src/types/assistant";
import type { AssistantReadChip, AssistantTranscriptMessage } from "./transcriptModel";
import {
  applyAssistantEvent,
  applyTurnEvent,
  canGiveFeedbackOn,
  createTranscriptMessage,
  historyOf,
  MAX_HISTORY_MESSAGES,
  readLabelOfClientTool,
  signedHistoryOf,
  tailLinesOf,
  visibleReadsOf
} from "./transcriptModel";

describe("transcriptModel", () => {
  describe(applyAssistantEvent.name, () => {
    it("appends streamed text", () => {
      const message = applyAssistantEvent(answer({ text: "Your " }), { type: "text_delta", text: "lease is active." });

      expect(message.text).toBe("Your lease is active.");
    });

    it("adds a read chip named after the tool when a tool starts", () => {
      const message = applyAssistantEvent(answer(), { type: "tool_started", toolCallId: "t-1", name: "get_lease_close_reason" });

      expect(message.reads).toEqual([{ id: "t-1", tool: "get_lease_close_reason", label: "Reading lease close reason", ok: true }]);
    });

    it("replaces the chip with the summary of what the tool read", () => {
      const started = applyAssistantEvent(answer(), { type: "tool_started", toolCallId: "t-1", name: "get_bids" });

      const message = applyAssistantEvent(started, {
        type: "tool_result_summary",
        toolCallId: "t-1",
        name: "get_bids",
        ok: true,
        summary: "Read the bids on deployment 42"
      });

      expect(message.reads).toEqual([{ id: "t-1", tool: "get_bids", label: "Read the bids on deployment 42", ok: true }]);
    });

    it.each([
      ["list_deployments", "Could not read your deployments"],
      ["get_deployment", "Could not read the deployment"],
      ["get_bids", "Could not read the bids"],
      ["get_balance_and_spend", "Could not read your balance and spend"],
      ["get_lease_close_reason", "Could not read why the deployment closed"],
      ["list_templates", "Could not search the template gallery"],
      ["search_docs", "Could not search the Console docs"],
      ["check_availability", "Could not check which providers could bid"],
      ["read_logs", "Could not read the logs"],
      ["read_events", "Could not read the events"],
      ["read_configure_form", "Could not read the configure form"],
      ["open_shell", "Could not finish a check"],
      ["toString", "Could not finish a check"]
    ])("words a failed %s for the user instead of naming the tool", (name, label) => {
      const message = applyAssistantEvent(answer(), { type: "tool_result_summary", toolCallId: "t-1", name, ok: false, summary: `Could not run ${name}` });

      expect(message.reads).toEqual([{ id: "t-1", tool: name, label, ok: false }]);
    });

    it("keeps the tool name when the summary is empty, and adds a chip for a summary of a tool it never saw start", () => {
      const message = applyAssistantEvent(answer(), { type: "tool_result_summary", toolCallId: "t-2", name: "search_docs", ok: true, summary: "" });

      expect(message.reads).toEqual([{ id: "t-2", tool: "search_docs", label: "Reading docs", ok: true }]);
    });

    it("leaves the other chips alone when a summary arrives", () => {
      const events: AssistantStreamEvent[] = [
        { type: "tool_started", toolCallId: "t-1", name: "list_deployments" },
        { type: "tool_started", toolCallId: "t-2", name: "get_balance_and_spend" },
        { type: "tool_result_summary", toolCallId: "t-2", name: "get_balance_and_spend", ok: true, summary: "balance" }
      ];

      const message = events.reduce(applyAssistantEvent, answer());

      expect(message.reads.map(read => read.label)).toEqual(["Reading deployments", "balance"]);
    });

    it("names a tool without a read verb by what it does", () => {
      const message = applyAssistantEvent(answer(), { type: "tool_started", toolCallId: "t-1", name: "check_availability" });

      expect(message.reads).toEqual([{ id: "t-1", tool: "check_availability", label: "Check availability", ok: true }]);
    });

    it("adds no chip for a proposal, which shows as its card", () => {
      const events: AssistantStreamEvent[] = [
        { type: "tool_started", toolCallId: "t-1", name: "list_templates" },
        { type: "tool_started", toolCallId: "t-2", name: "propose_create_deployment" },
        { type: "tool_result_summary", toolCallId: "t-2", name: "propose_create_deployment", ok: true, summary: "Proposed create deployment" }
      ];

      const message = events.reduce(applyAssistantEvent, answer());

      expect(message.reads).toEqual([{ id: "t-1", tool: "list_templates", label: "Reading templates", ok: true }]);
    });

    it("adds a chip saying what the browser reads for a client tool", () => {
      const message = applyAssistantEvent(answer(), {
        type: "client_tool_request",
        toolCallId: "t-3",
        name: "read_logs",
        arguments: { dseq: "1", service: "web", tailLines: 100 },
        maxLength: 16000
      });

      expect(message.reads).toEqual([{ id: "t-3", tool: "read_logs", label: "Read logs (web, last 100 lines)", ok: true }]);
    });

    it("replaces the started chip of a browser read with what the browser reads", () => {
      const events: AssistantStreamEvent[] = [
        { type: "tool_started", toolCallId: "t-1", name: "list_deployments" },
        { type: "tool_started", toolCallId: "t-3", name: "read_logs" },
        { type: "client_tool_request", toolCallId: "t-3", name: "read_logs", arguments: { dseq: "1", tailLines: 100 }, maxLength: 16000 }
      ];

      const message = events.reduce(applyAssistantEvent, answer());

      expect(message.reads).toEqual([
        { id: "t-1", tool: "list_deployments", label: "Reading deployments", ok: true },
        { id: "t-3", tool: "read_logs", label: "Read logs (last 100 lines)", ok: true }
      ]);
    });

    it("collects proposed actions", () => {
      const action: AssistantAction = { type: "send_manifest_again", tier: "confirm", dseq: "42" };

      const message = applyAssistantEvent(answer(), { type: "action_proposal", proposalId: "p-1", action });

      expect(message.proposals).toEqual([{ proposalId: "p-1", action, diagnosis: undefined }]);
    });

    it("keeps the diagnosis behind a proposed fix", () => {
      const action: AssistantAction = { type: "send_manifest_again", tier: "confirm", dseq: "42" };
      const diagnosis = { summary: "Out of memory", evidence: ["OOMKilled"] };
      const message = applyAssistantEvent(answer(), { type: "action_proposal", proposalId: "p-1", action, diagnosis });

      expect(message.proposals).toEqual([{ proposalId: "p-1", action, diagnosis }]);
    });

    it("remembers why the assistant suggested live help", () => {
      expect(answer().liveHelpReason).toBeNull();
      expect(applyAssistantEvent(answer({ text: "Ask on Discord" }), { type: "live_help_suggested", reason: "provider_side_issue" })).toEqual(
        answer({ text: "Ask on Discord", liveHelpReason: "provider_side_issue" })
      );
    });

    it("ignores events that do not change the answer", () => {
      const message = answer({ text: "Done" });

      expect(applyAssistantEvent(message, { type: "done", reason: "stop" })).toBe(message);
      expect(applyAssistantEvent(message, { type: "error", code: "assistant_error", message: "x" })).toBe(message);
    });

    it("keeps the signature the api sends when the answer is done", () => {
      expect(answer().signature).toBeNull();

      const message = applyAssistantEvent(answer({ text: "Your lease is active." }), { type: "done", reason: "stop", answerSignature: "sig-1" });

      expect(message).toEqual(answer({ text: "Your lease is active.", signature: "sig-1" }));
    });

    it("replaces the signature from a paused stream with the one from the resumed stream", () => {
      const events: AssistantStreamEvent[] = [
        { type: "text_delta", text: "Reading the logs." },
        { type: "done", reason: "awaiting_client_tool", answerSignature: "sig-paused" },
        { type: "text_delta", text: " It ran out of memory." },
        { type: "done", reason: "stop", answerSignature: "sig-resumed" }
      ];

      const message = events.reduce(applyAssistantEvent, answer());

      expect(message).toEqual(answer({ text: "Reading the logs. It ran out of memory.", signature: "sig-resumed" }));
    });

    it("drops the paused stream's signature once the resumed stream adds text", () => {
      const events: AssistantStreamEvent[] = [
        { type: "text_delta", text: "Reading the logs." },
        { type: "done", reason: "awaiting_client_tool", answerSignature: "sig-paused" },
        { type: "text_delta", text: " It ran out" },
        { type: "error", code: "assistant_error", message: "x" }
      ];

      const message = events.reduce(applyAssistantEvent, answer());

      expect(message).toEqual(answer({ text: "Reading the logs. It ran out", signature: null }));
    });

    it("keeps the turn the api traced when the answer is done, and the resumed stream's turn over the paused one's", () => {
      const events: AssistantStreamEvent[] = [
        { type: "text_delta", text: "Reading the logs." },
        { type: "done", reason: "awaiting_client_tool", turnId: "turn-paused" },
        { type: "text_delta", text: " It ran out of memory." },
        { type: "done", reason: "stop", answerSignature: "sig-1", turnId: "turn-resumed" }
      ];

      const message = events.reduce(applyAssistantEvent, answer());

      expect(message).toEqual(answer({ text: "Reading the logs. It ran out of memory.", signature: "sig-1", turnId: "turn-resumed" }));
    });

    it("keeps the earlier turn when a done event carries none", () => {
      const message = applyAssistantEvent(answer({ text: "Hi", turnId: "turn-1" }), { type: "done", reason: "stop", answerSignature: "sig-2" });

      expect(message).toEqual(answer({ text: "Hi", turnId: "turn-1", signature: "sig-2" }));
    });
  });

  describe(createTranscriptMessage.name, () => {
    it("starts unrated, unreported and outside any conversation or turn", () => {
      expect(createTranscriptMessage("m-1", "assistant", "Hi")).toEqual({
        id: "m-1",
        role: "assistant",
        text: "Hi",
        reads: [],
        proposals: [],
        liveHelpReason: null,
        redactedSecretCount: 0,
        signature: null,
        conversationId: null,
        turnId: null,
        rating: null,
        isRating: false,
        reported: false
      });
    });
  });

  describe(canGiveFeedbackOn.name, () => {
    it("allows feedback on an answer with text, a conversation and a turn", () => {
      expect(canGiveFeedbackOn(answer({ text: "Hi", conversationId: "c-1", turnId: "turn-1" }))).toBe(true);
    });

    it.each([
      { name: "a question", message: { role: "user" as const, text: "Hi", conversationId: "c-1", turnId: "turn-1" } },
      { name: "an answer without a turn", message: { text: "Hi", conversationId: "c-1" } },
      { name: "an answer outside a conversation", message: { text: "Hi", turnId: "turn-1" } },
      { name: "an answer without text", message: { text: "  ", conversationId: "c-1", turnId: "turn-1" } }
    ])("allows none on $name", ({ message }) => {
      expect(canGiveFeedbackOn(answer(message))).toBe(false);
    });
  });

  describe(visibleReadsOf.name, () => {
    it("keeps only the success of a tool that failed and was retried, marked as retried", () => {
      const reads = [
        read({ id: "t-1", tool: "list_templates" }),
        read({ id: "t-2", tool: "check_availability", ok: false }),
        read({ id: "t-3", tool: "check_availability" })
      ];

      expect(visibleReadsOf(reads)).toEqual([
        { ...reads[0], retried: false },
        { ...reads[2], retried: true }
      ]);
    });

    it("keeps a failure the tool never got right in the answer", () => {
      const reads = [read({ id: "t-1", tool: "check_availability", ok: false }), read({ id: "t-2", tool: "search_docs" })];

      expect(visibleReadsOf(reads)).toEqual([
        { ...reads[0], retried: false },
        { ...reads[1], retried: false }
      ]);
    });

    it("keeps a failure that came after the tool's last success", () => {
      const reads = [read({ id: "t-1", tool: "get_bids" }), read({ id: "t-2", tool: "get_bids", ok: false })];

      expect(visibleReadsOf(reads)).toEqual([
        { ...reads[0], retried: false },
        { ...reads[1], retried: false }
      ]);
    });

    function read(input: Partial<AssistantReadChip> & Pick<AssistantReadChip, "id" | "tool">): AssistantReadChip {
      return { label: input.tool, ok: true, ...input };
    }
  });

  describe(readLabelOfClientTool.name, () => {
    it("names events and the default tail when no service is asked for", () => {
      expect(readLabelOfClientTool({ name: "read_events", arguments: { dseq: "1" } })).toBe("Read events (last 200 lines)");
    });

    it("names the configure form read without a line count", () => {
      expect(readLabelOfClientTool({ name: "read_configure_form", arguments: {} })).toBe("Read the configure form");
    });
  });

  describe(tailLinesOf.name, () => {
    it("reads 200 lines unless the assistant asks for another count", () => {
      expect(tailLinesOf({ arguments: { dseq: "1" } })).toBe(200);
      expect(tailLinesOf({ arguments: { dseq: "1", tailLines: 50 } })).toBe(50);
    });
  });

  describe(historyOf.name, () => {
    it("resends messages with text, oldest first", () => {
      const history = historyOf([
        createTranscriptMessage("1", "user", "Why no bids?"),
        createTranscriptMessage("2", "assistant", "  "),
        createTranscriptMessage("3", "assistant", "No provider has 8 GPUs free.")
      ]);

      expect(history).toEqual([
        { role: "user", content: "Why no bids?" },
        { role: "assistant", content: "No provider has 8 GPUs free." }
      ]);
    });

    it("keeps only the latest messages the api accepts and caps each one's length", () => {
      const messages = Array.from({ length: MAX_HISTORY_MESSAGES + 2 }, (_, index) => createTranscriptMessage(`${index}`, "user", `message ${index}`));
      messages.push(createTranscriptMessage("long", "assistant", "x".repeat(9000)));

      const history = historyOf(messages);

      expect(history).toHaveLength(MAX_HISTORY_MESSAGES);
      expect(history[0].content).toBe("message 3");
      expect(history.at(-1)?.content).toHaveLength(8000);
    });

    it("sends each answer's signature back in the history", () => {
      const history = historyOf([createTranscriptMessage("1", "user", "Why no bids?"), answer({ text: "No provider has 8 GPUs free.", signature: "sig-1" })]);

      expect(history).toStrictEqual([
        { role: "user", content: "Why no bids?" },
        { role: "assistant", content: "No provider has 8 GPUs free.", signature: "sig-1" }
      ]);
    });

    it("sends an answer without a signature as before", () => {
      const history = historyOf([answer({ text: "No provider has 8 GPUs free." })]);

      expect(history).toStrictEqual([{ role: "assistant", content: "No provider has 8 GPUs free." }]);
    });

    it("never adds a signature to the user's messages", () => {
      const history = historyOf([{ ...createTranscriptMessage("1", "user", "Why no bids?"), signature: "sig-1" }]);

      expect(history).toStrictEqual([{ role: "user", content: "Why no bids?" }]);
    });
  });

  describe(signedHistoryOf.name, () => {
    it("leaves out answers without a signature and keeps the questions and signed answers", () => {
      const history = signedHistoryOf([
        createTranscriptMessage("1", "user", "Why no bids?"),
        answer({ text: "No provider has", signature: null }),
        createTranscriptMessage("3", "user", "Try again"),
        answer({ text: "No provider has 8 GPUs free.", signature: "sig-1" })
      ]);

      expect(history).toStrictEqual([
        { role: "user", content: "Why no bids?" },
        { role: "user", content: "Try again" },
        { role: "assistant", content: "No provider has 8 GPUs free.", signature: "sig-1" }
      ]);
    });

    it("keeps the latest messages the api accepts after leaving out unsigned answers", () => {
      const messages = Array.from({ length: MAX_HISTORY_MESSAGES }, (_, index) => createTranscriptMessage(`${index}`, "user", `message ${index}`));
      messages.push(answer({ text: "cut off" }));

      const history = signedHistoryOf(messages);

      expect(history).toHaveLength(MAX_HISTORY_MESSAGES);
      expect(history[0].content).toBe("message 0");
    });
  });

  describe(applyTurnEvent.name, () => {
    const ids = { questionId: "q-1", answerId: "a-1" };

    it("marks the question with the count of secrets removed, adding up over a turn", () => {
      const messages = [createTranscriptMessage("q-0", "user", "earlier"), createTranscriptMessage("q-1", "user", "my key"), answer()];

      const once = applyTurnEvent(messages, ids, { type: "secret_redacted", count: 1 });
      const twice = applyTurnEvent(once, ids, { type: "secret_redacted", count: 2 });

      expect(twice.map(message => message.redactedSecretCount)).toEqual([0, 3, 0]);
    });

    it("builds the answer from every other event", () => {
      const messages = [createTranscriptMessage("q-1", "user", "hi"), answer()];

      const next = applyTurnEvent(messages, ids, { type: "text_delta", text: "Hello" });

      expect(next.map(message => message.text)).toEqual(["hi", "Hello"]);
    });
  });

  function answer(input: Partial<AssistantTranscriptMessage> = {}): AssistantTranscriptMessage {
    return { ...createTranscriptMessage("a-1", "assistant"), ...input };
  }
});
