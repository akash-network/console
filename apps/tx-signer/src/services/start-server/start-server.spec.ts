import { mock } from "@akashnetwork/dev-config/test/mock";
import type { LoggerService } from "@akashnetwork/logging";
import { describe, expect, it } from "bun:test";
import { EventEmitter } from "events";
import { Hono } from "hono";

import { startServer } from "./start-server";

describe(startServer.name, () => {
  it("starts and returns a server", async () => {
    const app = new Hono();
    const logger = mock<LoggerService>();
    const emitter = new EventEmitter();

    const server = await startServer(app, logger, emitter, { port: 0 });
    expect(server).toBeDefined();

    await new Promise<void>(resolve => server?.close(() => resolve()));
  });
});
