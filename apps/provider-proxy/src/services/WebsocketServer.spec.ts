import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, onTestFinished, vi } from "bun:test";
import { EventEmitter } from "node:events";
import WebSocket from "ws";
import { z } from "zod";

import { emitVerifiedWhenOpen, isJwtExpiredError, isShellWithoutStdin, stopAnsweringPings } from "./WebsocketServer";

describe("emitVerifiedWhenOpen", () => {
  it("emits 'verified' synchronously when the socket is already OPEN", () => {
    const { ws } = setup({ readyState: WebSocket.OPEN });
    const listener = vi.fn();
    ws.on("verified", listener);

    emitVerifiedWhenOpen(ws);

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("emits 'verified' only after the socket transitions to OPEN", () => {
    const { ws } = setup({ readyState: WebSocket.CONNECTING });
    const listener = vi.fn();
    ws.on("verified", listener);

    emitVerifiedWhenOpen(ws);

    expect(listener).not.toHaveBeenCalled();

    ws.emit("open");

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("attaches a one-shot listener so subsequent 'open' events do not re-emit", () => {
    const { ws } = setup({ readyState: WebSocket.CONNECTING });
    const listener = vi.fn();
    ws.on("verified", listener);

    emitVerifiedWhenOpen(ws);
    ws.emit("open");
    ws.emit("open");

    expect(listener).toHaveBeenCalledTimes(1);
  });

  function setup(input: { readyState: number }) {
    const emitter = new EventEmitter();
    const ws = mock<WebSocket>({
      readyState: input.readyState as WebSocket["readyState"],
      emit: emitter.emit.bind(emitter) as WebSocket["emit"],
      on: emitter.on.bind(emitter) as WebSocket["on"],
      once: emitter.once.bind(emitter) as WebSocket["once"]
    });
    return { ws };
  }
});

describe("isJwtExpiredError", () => {
  it("returns true for a custom issue on auth.token with 'Token has expired'", () => {
    const error = buildZodError([
      {
        code: z.ZodIssueCode.custom,
        path: ["auth", "token"],
        message: "is not a valid JWT token",
        params: { errors: ["Token has expired"] }
      }
    ]);

    expect(isJwtExpiredError(error)).toBe(true);
  });

  it("returns false when the issue path is not auth.token", () => {
    const error = buildZodError([
      {
        code: z.ZodIssueCode.custom,
        path: ["auth", "certPem"],
        message: "is not a valid certificate",
        params: { errors: ["Token has expired"] }
      }
    ]);

    expect(isJwtExpiredError(error)).toBe(false);
  });

  it("returns false when the issue code is not custom", () => {
    const error = buildZodError([
      {
        code: z.ZodIssueCode.invalid_type,
        path: ["auth", "token"],
        message: "Invalid input: expected string, received undefined",
        expected: "string"
      }
    ]);

    expect(isJwtExpiredError(error)).toBe(false);
  });

  it("returns false when params.errors does not include the expired marker", () => {
    const error = buildZodError([
      {
        code: z.ZodIssueCode.custom,
        path: ["auth", "token"],
        message: "is not a valid JWT token",
        params: { errors: ["Invalid token"] }
      }
    ]);

    expect(isJwtExpiredError(error)).toBe(false);
  });

  it("returns false when params is missing", () => {
    const error = buildZodError([
      {
        code: z.ZodIssueCode.custom,
        path: ["auth", "token"],
        message: "is not a valid JWT token"
      }
    ]);

    expect(isJwtExpiredError(error)).toBe(false);
  });

  it("returns true when at least one issue in the list matches", () => {
    const error = buildZodError([
      { code: z.ZodIssueCode.custom, path: ["url"], message: "bad url" },
      {
        code: z.ZodIssueCode.custom,
        path: ["auth", "token"],
        message: "is not a valid JWT token",
        params: { errors: ["Token has expired"] }
      }
    ]);

    expect(isJwtExpiredError(error)).toBe(true);
  });

  function buildZodError(issues: z.core.$ZodIssue[]) {
    return new z.ZodError(issues);
  }
});

describe(isShellWithoutStdin.name, () => {
  it.each([
    { session: "a shell without stdin", path: "/lease/1/1/1/shell?stdin=0&tty=0&podIndex=0&cmd0=cat", expected: true },
    { session: "a shell with stdin", path: "/lease/1/1/1/shell?stdin=1&tty=1&podIndex=0&cmd0=sh", expected: false },
    { session: "a log stream", path: "/lease/1/1/1/logs?follow=true&tail=100", expected: false },
    { session: "an event stream", path: "/lease/1/1/1/kubeevents?follow=true", expected: false }
  ])("returns $expected for $session", ({ path, expected }) => {
    expect(isShellWithoutStdin(`wss://provider.example.com:8443${path}`)).toBe(expected);
  });
});

describe(stopAnsweringPings.name, () => {
  it("keeps the socket from sending pongs", () => {
    const ws = mock<WebSocket>();
    const { pong: sendPong } = ws;

    stopAnsweringPings(ws);
    ws.pong();

    expect(sendPong).not.toHaveBeenCalled();
  });

  it("reports each skipped pong as sent so ws does not count it toward its pending pong limit", () => {
    const ws = mock<WebSocket>();
    const reportPongSent = vi.fn();

    stopAnsweringPings(ws);
    ws.pong(Buffer.alloc(0), false, reportPongSent);

    expect(reportPongSent).toHaveBeenCalledTimes(1);
  });

  it("keeps a real socket open after more pings than ws allows unanswered", async () => {
    const { client, serverSide } = await setup();
    stopAnsweringPings(client);
    const pingsToSend = 100;
    let pingsReceived = 0;
    const allPingsReceived = new Promise<void>((resolve, reject) => {
      client.on("ping", () => {
        pingsReceived++;
        if (pingsReceived === pingsToSend) resolve();
      });
      client.once("close", () => reject(new Error(`client closed after ${pingsReceived} of ${pingsToSend} pings`)));
    });

    for (let ping = 0; ping < pingsToSend; ping++) serverSide.ping();
    await allPingsReceived;

    expect(client.readyState).toBe(WebSocket.OPEN);
  });

  async function setup() {
    const wss = new WebSocket.Server({ port: 0 });
    await new Promise(resolve => wss.once("listening", resolve));
    const serverSideConnected = new Promise<WebSocket>(resolve => wss.once("connection", resolve));
    const client = new WebSocket(`ws://127.0.0.1:${(wss.address() as { port: number }).port}`);
    await new Promise(resolve => client.once("open", resolve));
    const serverSide = await serverSideConnected;
    serverSide.on("error", () => {});
    onTestFinished(async () => {
      client.terminate();
      await new Promise(resolve => wss.close(resolve));
    });
    return { client, serverSide, wss };
  }
});
