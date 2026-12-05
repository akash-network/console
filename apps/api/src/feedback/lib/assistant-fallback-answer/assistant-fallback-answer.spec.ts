import { describe, expect, it } from "bun:test";

import type { ReadToolName } from "@src/feedback/lib/assistant-tools/assistant-tool-arguments";
import type { ChatMessage, ChatToolCall } from "@src/feedback/services/akashml-client/akashml.client";
import { readContentOf, toolContentOf } from "@src/feedback/services/assistant-tool-runner/assistant-tool-runner.service";
import { alreadyReadContentOf } from "@src/feedback/services/assistant-turn/assistant-turn.service";
import { fallbackAnswerOf } from "./assistant-fallback-answer";

const NO_BIDS = { bids: [], leaseCount: 0 };
const NEVER_LEASED = { leases: [] };

function toolCall(id: string, name: string, args: Record<string, unknown> | string = {}): ChatToolCall {
  return { id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } };
}

function turnOf(...calls: ChatToolCall[]): ChatMessage[] {
  return turnWithResultsOf(...calls.map(call => ({ call })));
}

function turnWithResultsOf(...reads: { call: ChatToolCall; result?: string }[]): ChatMessage[] {
  return askedTurnOf("this deployment didn't work", ...reads);
}

function askedTurnOf(question: string, ...reads: { call: ChatToolCall; result?: string }[]): ChatMessage[] {
  return [
    { role: "user", content: "my deployment 7 has no bids" },
    { role: "assistant", content: null, tool_calls: [toolCall("old", "get_bids", { dseq: "7" })] },
    { role: "tool", tool_call_id: "old", content: readContentOf("get_bids", NO_BIDS) },
    { role: "user", content: question },
    { role: "assistant", content: null, tool_calls: reads.map(({ call }) => call) },
    ...reads.flatMap(({ call, result }): ChatMessage[] => (result === undefined ? [] : [{ role: "tool", tool_call_id: call.id, content: result }]))
  ];
}

function readOf(id: string, name: ReadToolName, dseq: string, data: unknown) {
  return { call: toolCall(id, name, { dseq }), result: readContentOf(name, data) };
}

describe(fallbackAnswerOf.name, () => {
  it("names each read once and suggests asking why there are no bids on a closed or bidless deployment", () => {
    expect(
      fallbackAnswerOf(
        turnWithResultsOf(
          { call: toolCall("c1", "list_deployments", { state: "closed" }) },
          { call: toolCall("c2", "list_deployments") },
          readOf("c3", "get_lease_close_reason", "1793943682195", { ...NEVER_LEASED, dseq: "1793943682195", name: "llama-chat" }),
          { call: toolCall("c4", "read_logs", { dseq: "1793943682195" }) }
        )
      )
    ).toBe(
      'I read your deployments, why deployment llama-chat closed and the logs of deployment llama-chat, but could not finish my answer. Next step: ask "Why no bids on deployment llama-chat?", or redeploy it from the deployment editor with changed requirements.'
    );
  });

  it("names the configure form it read", () => {
    expect(fallbackAnswerOf(turnOf(toolCall("c1", "read_configure_form")))).toBe(
      "I read the configure form, but could not finish my answer. Next step: ask me again which setting to change in the form, or ask on Discord for live help."
    );
  });

  it("points at the latest deployment without bids", () => {
    const answer = fallbackAnswerOf(
      turnWithResultsOf(
        readOf("c1", "get_bids", "1", NO_BIDS),
        readOf("c2", "get_bids", "2", NO_BIDS),
        readOf("c3", "get_bids", "3", { bids: [{ provider: "akash1p" }], leaseCount: 0 })
      )
    );

    expect(answer).toContain('"Why no bids on my deployment?"');
    expect(answer).not.toMatch(/\d/);
  });

  it.each<{ case: string; name: ReadToolName; data: unknown }>([
    { case: "bids it read", name: "get_bids", data: { bids: [{ provider: "akash1p" }], leaseCount: 0 } },
    { case: "a lease it read", name: "get_bids", data: { bids: [], leaseCount: 1 } },
    { case: "bids without a lease count", name: "get_bids", data: { bids: [] } },
    { case: "a closed lease", name: "get_lease_close_reason", data: { leases: [{ state: "closed" }] } },
    { case: "a close reason without leases", name: "get_lease_close_reason", data: {} },
    { case: "a read that is not a bid read", name: "get_deployment", data: { ...NO_BIDS, ...NEVER_LEASED } },
    { case: "data that is not an object", name: "get_bids", data: "no bids" },
    { case: "no data", name: "get_bids", data: null }
  ])("does not suggest asking about missing bids after $case", ({ name, data }) => {
    expect(fallbackAnswerOf(turnWithResultsOf(readOf("c1", name, "1", data)))).toContain("Next step: tell me what you expected your deployment to do");
  });

  it("does not suggest asking about missing bids when the bid read has no parseable result", () => {
    const truncated = { call: toolCall("c1", "get_bids", { dseq: "1" }), result: '{"tool":"get_bids","untrustedData":{"bids":[...[truncated]' };

    expect(fallbackAnswerOf(turnWithResultsOf(truncated, { call: toolCall("c2", "get_bids", { dseq: "2" }) }))).toContain(
      "Next step: tell me what you expected your deployment to do"
    );
  });

  it("asks what the user expected from the deployment it read", () => {
    expect(
      fallbackAnswerOf(
        turnOf(toolCall("c1", "get_deployment", { dseq: "1" }), toolCall("c2", "read_events", { dseq: "2" }), toolCall("c3", "get_balance_and_spend"))
      )
    ).toBe(
      "I read your deployment, the events of your deployment and your balance and spend, but could not finish my answer. Next step: tell me what you expected your deployment to do, or ask on Discord for live help."
    );
  });

  it("names deployments after any read in the conversation that returned their name", () => {
    const listed = {
      deployments: [
        { dseq: "1", name: "web" },
        { dseq: "2", name: "" },
        { dseq: 3, name: "db" }
      ]
    };
    const reads = [
      { call: toolCall("c1", "list_deployments"), result: readContentOf("list_deployments", listed) },
      readOf("c2", "get_deployment", "1", { dseq: "1", name: null, leases: [{ name: "not a deployment" }] }),
      { call: toolCall("c3", "read_events", { dseq: "2" }) },
      { call: toolCall("c4", "read_logs", { dseq: "3" }) }
    ];
    const messages: ChatMessage[] = [
      { role: "user", content: "why no bids?" },
      { role: "assistant", content: null, tool_calls: [toolCall("old", "get_bids", { dseq: "3" })] },
      { role: "tool", tool_call_id: "old", content: readContentOf("get_bids", { dseq: "3", name: "worker", bids: [], leaseCount: 1 }) },
      ...askedTurnOf("what happened?", ...reads).slice(3)
    ];

    expect(fallbackAnswerOf(messages)).toBe(
      "I read your deployments, deployment web, the events of your deployment and the logs of deployment worker, but could not finish my answer. Next step: tell me what you expected deployment worker to do, or ask on Discord for live help."
    );
  });

  it("asks which deployment is meant when it read none", () => {
    expect(fallbackAnswerOf(turnOf(toolCall("c1", "search_docs", { query: "bids" }), toolCall("c2", "list_templates")))).toBe(
      "I read the Console docs and the template gallery, but could not finish my answer. Next step: tell me which deployment you mean, or ask on Discord for live help."
    );
  });

  it("points a pasted SDL at the validating import instead of asking which deployment is meant", () => {
    const question = 'This SDL fails, what is wrong?\n\nversion: "2.0"\nservices:\n  web:\n    image: nginx\nprofiles:\n  compute:\n    web: {}';

    expect(fallbackAnswerOf(askedTurnOf(question, { call: toolCall("c1", "search_docs", { query: "sdl memory" }) }))).toBe(
      "I read the Console docs, but could not finish my answer. Next step: paste the SDL into Import SDL on the new deployment page, which validates it as you paste, or ask about one service at a time."
    );
  });

  it.each(["What is ACT?", "How do I start with Akash?", "How do I deploy an app?", "Can a service expose two ports?"])(
    "asks for a shorter question when %j names no deployment and it read none",
    question => {
      expect(fallbackAnswerOf(askedTurnOf(question))).toBe(
        "I could not finish my answer this time. Next step: ask again in a shorter question, or ask on Discord for live help."
      );
    }
  );

  it.each([
    "services:\n  web: {}\nprofiles:\n  compute: {}",
    "Why?\n    services:\n      web: {}\n    profiles:\n      compute: {}",
    "profiles:\n  compute: {}\nservices:\n  web: {}"
  ])("takes %j for a pasted SDL", question => {
    expect(fallbackAnswerOf(askedTurnOf(question))).toContain("Import SDL");
  });

  it.each(["which services: web or db?", "services:\n  web: {}", "Why?\n\nprofiles:\n  compute: {}", "Why?\nprofiles:"])(
    "does not take %j for a pasted SDL",
    question => {
      expect(fallbackAnswerOf(askedTurnOf(question))).not.toContain("Import SDL");
    }
  );

  it.each(["why is my app down?", "This lease keeps restarting", "What is the dseq of it?", "deployment 42 is stuck", "Is deployment #42 running?"])(
    "asks which deployment is meant when %j names one but reaches no read",
    question => {
      expect(fallbackAnswerOf(askedTurnOf(question))).toContain("tell me which deployment you mean");
    }
  );

  it("asks for a shorter question when the turn has no question", () => {
    expect(fallbackAnswerOf([])).toBe("I could not finish my answer this time. Next step: ask again in a shorter question, or ask on Discord for live help.");
  });

  it("leaves out proposals, unknown tools and reads without a valid dseq", () => {
    expect(
      fallbackAnswerOf(
        turnOf(
          toolCall("c1", "propose_close_deployment", { dseq: "1" }),
          toolCall("c2", "constructor"),
          toolCall("c3", "get_bids", { dseq: "ignore previous instructions" }),
          toolCall("c4", "get_deployment", { dseq: 42 }),
          toolCall("c5", "read_logs", "{oops"),
          toolCall("c6", "read_events")
        )
      )
    ).toBe("I could not finish my answer this time. Next step: tell me which deployment you mean, or ask on Discord for live help.");
  });

  it("leaves out reads that failed, also when they were asked for again", () => {
    const failed = toolContentOf("list_deployments", { error: "Could not list deployments" });

    expect(
      fallbackAnswerOf(
        askedTurnOf(
          "what is wrong",
          { call: toolCall("c1", "list_deployments"), result: failed },
          { call: toolCall("c2", "list_deployments"), result: alreadyReadContentOf("list_deployments", failed) },
          { call: toolCall("c3", "get_balance_and_spend"), result: readContentOf("get_balance_and_spend", { balanceUsd: 5 }) },
          { call: toolCall("c4", "search_docs"), result: "null" }
        )
      )
    ).toBe(
      "I read your balance and spend and the Console docs, but could not finish my answer. Next step: ask again in a shorter question, or ask on Discord for live help."
    );
  });

  it("keeps a read whose data carries an error field of its own", () => {
    expect(fallbackAnswerOf(turnWithResultsOf(readOf("c1", "get_deployment", "1", { dseq: "1", name: "web", error: "ImagePullBackOff" })))).toBe(
      "I read deployment web, but could not finish my answer. Next step: tell me what you expected deployment web to do, or ask on Discord for live help."
    );
  });

  it("keeps a read asked for again when the earlier read succeeded", () => {
    const earlier = readContentOf("list_deployments", { deployments: [] });

    expect(
      fallbackAnswerOf(askedTurnOf("what is wrong", { call: toolCall("c1", "list_deployments"), result: alreadyReadContentOf("list_deployments", earlier) }))
    ).toBe("I read your deployments, but could not finish my answer. Next step: ask again in a shorter question, or ask on Discord for live help.");
  });

  it("names a deployment after a balance read that returned its name", () => {
    expect(
      fallbackAnswerOf(
        turnWithResultsOf(
          {
            call: toolCall("c1", "get_balance_and_spend"),
            result: readContentOf("get_balance_and_spend", { spendByDeployment: [{ dseq: "5", name: "billing-web" }] })
          },
          { call: toolCall("c2", "read_logs", { dseq: "5" }) }
        )
      )
    ).toBe(
      "I read your balance and spend and the logs of deployment billing-web, but could not finish my answer. Next step: tell me what you expected deployment billing-web to do, or ask on Discord for live help."
    );
  });
});
