import { mock } from "@akashnetwork/dev-config/test/mock";
import type { LoggerService } from "@akashnetwork/logging";
import type { ServerType } from "@hono/node-server";
import { afterEach, describe, expect, it, vi } from "bun:test";
import EventEmitter from "events";
import type { Hono } from "hono";
import { setTimeout as delay } from "timers/promises";
import type { DependencyContainer } from "tsyringe";

import type { AppInitializer } from "@src/core/providers/app-initializer";
import { APP_INITIALIZER, ON_APP_START } from "@src/core/providers/app-initializer";
import { startServer } from "./start-server";

describe("startServer", () => {
  afterEach(() => {
    startedServer?.close();
  });

  it("starts server with all initialization steps", async () => {
    const { start, container, logger } = setup();

    const server = await start();

    expect(server?.listening).toBe(true);
    expect(container.resolveAll).toHaveBeenCalledWith(APP_INITIALIZER);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "SERVER_STARTING",
        url: expect.stringMatching(/^http:\/\/localhost:\d+$/)
      })
    );
  });

  it("call beforeStart callback before running APP_INITIALIZERs", async () => {
    const beforeStart = vi.fn().mockResolvedValue(undefined);
    const { start, container } = setup({ beforeStart });

    await start();

    expect(beforeStart.mock.invocationCallOrder[0]).toBeLessThan(container.resolveAll.mock.invocationCallOrder[0]);
  });

  it("resolves all APP_INITIALIZER services and call their ON_APP_START methods", async () => {
    const initializers: AppInitializer[] = [{ [ON_APP_START]: vi.fn().mockResolvedValue(undefined) }, { [ON_APP_START]: vi.fn().mockResolvedValue(undefined) }];
    const { start, container } = setup({ initializers });

    await start();

    expect(container.resolveAll).toHaveBeenCalledWith(APP_INITIALIZER);
    expect(initializers[0][ON_APP_START]).toHaveBeenCalled();
    expect(initializers[1][ON_APP_START]).toHaveBeenCalled();
  });

  it("registers shutdown handlers for process events", async () => {
    const { start, processEvents } = setup({});

    vi.spyOn(processEvents, "on");
    await start();

    expect(processEvents.on).toHaveBeenCalledWith("SIGTERM", expect.any(Function));
    expect(processEvents.on).toHaveBeenCalledWith("SIGINT", expect.any(Function));
    expect(processEvents.on).toHaveBeenCalledWith("exit", expect.any(Function));
  });

  it("disposes container when server is closed", async () => {
    const { start, container } = setup();

    const server = await start();
    server?.close();
    await delay(10);

    expect(container.dispose).toHaveBeenCalled();
  });

  it("disposes container when process receives SIGTERM signal", async () => {
    const { start, container, processEvents } = setup();

    const server = await start();
    const closeServer = vi.spyOn(server!, "close");
    processEvents.emit("SIGTERM");
    await delay(10);

    expect(closeServer).toHaveBeenCalled();
    expect(container.dispose).toHaveBeenCalled();
  });

  it("disposes container when process receives SIGINT signal", async () => {
    const { start, container, processEvents } = setup();

    const server = await start();
    const closeServer = vi.spyOn(server!, "close");
    processEvents.emit("SIGINT");
    await delay(10);

    expect(closeServer).toHaveBeenCalled();
    expect(container.dispose).toHaveBeenCalled();
  });

  it("disposes container when process receives exit signal", async () => {
    const { start, container, processEvents } = setup();

    const server = await start();
    const closeServer = vi.spyOn(server!, "close");
    processEvents.emit("exit");
    await delay(10);

    expect(closeServer).toHaveBeenCalled();
    expect(container.dispose).toHaveBeenCalled();
  });

  it("disposes container without logging an error when no `beforeDispose` is given", async () => {
    const { start, container, logger, processEvents } = setup();

    await start();
    processEvents.emit("SIGTERM");
    await delay(10);

    expect(container.dispose).toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("waits for `beforeDispose` to finish before disposing the container", async () => {
    let finishBeforeDispose = () => {};
    const beforeDispose = () => new Promise<void>(resolve => (finishBeforeDispose = resolve));
    const { start, container, processEvents } = setup({ beforeDispose });

    await start();
    processEvents.emit("SIGTERM");
    await delay(10);

    expect(container.dispose).not.toHaveBeenCalled();

    finishBeforeDispose();
    await delay(10);

    expect(container.dispose).toHaveBeenCalled();
  });

  it("disposes container when `beforeDispose` throws an error", async () => {
    const { start, container, processEvents } = setup({ beforeDispose: vi.fn().mockRejectedValue(new Error("Failed to drain")) });

    await start();
    processEvents.emit("SIGTERM");
    await delay(10);

    expect(container.dispose).toHaveBeenCalled();
  });

  it("disposes container when `beforeDispose` throws before returning a promise", async () => {
    const error = new Error("Failed to resolve the job queue");
    const { start, container, logger, processEvents } = setup({
      beforeDispose: () => {
        throw error;
      }
    });

    await start();
    processEvents.emit("SIGTERM");
    await delay(10);

    expect(logger.error).toHaveBeenCalledWith({ event: "BEFORE_DISPOSE_ERROR", error });
    expect(container.dispose).toHaveBeenCalled();
  });

  it("logs the error when `beforeDispose` throws an error", async () => {
    const error = new Error("Failed to drain");
    const { start, logger, processEvents } = setup({ beforeDispose: vi.fn().mockRejectedValue(error) });

    await start();
    processEvents.emit("SIGTERM");
    await delay(10);

    expect(logger.error).toHaveBeenCalledWith({ event: "BEFORE_DISPOSE_ERROR", error });
  });

  it("disposes only once when process receives multiple signals", async () => {
    const { start, container, processEvents } = setup();

    const server = await start();
    const closeServer = vi.spyOn(server!, "close");
    processEvents.emit("exit");
    processEvents.emit("SIGINT");
    processEvents.emit("SIGTERM");
    await delay(10);

    expect(closeServer).toHaveBeenCalledTimes(1);
    expect(container.dispose).toHaveBeenCalledTimes(1);
  });

  it("logs error when app.fetch throws an error", async () => {
    const error = new Error("Unexpected error");
    const { start, app, logger } = setup();
    app.fetch.mockImplementation(() => Promise.reject(error));

    const server = await start();
    const { port } = server!.address() as { port: number };

    await fetch(`http://localhost:${port}`).catch(() => {});
    await delay(10);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "OUTSIDE_OF_APP_ERROR",
        error
      })
    );
  });

  it("disposes container when `beforeStart` throws an error", async () => {
    const { start, container } = setup({ beforeStart: vi.fn().mockRejectedValue(new Error("Failed to start server")) });

    await start();
    await delay(10);

    expect(container.dispose).toHaveBeenCalled();
  });

  it("disposes container when `APP_INITIALIZER` throws an error", async () => {
    const { start, container } = setup({ initializers: [{ [ON_APP_START]: vi.fn().mockRejectedValue(new Error("Failed to start server")) }] });

    await start();
    await delay(10);

    expect(container.dispose).toHaveBeenCalled();
  });

  it("exits with a failure code when `beforeStart` throws an error", async () => {
    const { start, processEvents } = setup({ beforeStart: vi.fn().mockRejectedValue(new Error("Failed to migrate")) });

    await start();

    expect(processEvents.exitCode).toBe(1);
  });

  it("exits with a failure code when `APP_INITIALIZER` throws an error", async () => {
    const { start, processEvents } = setup({ initializers: [{ [ON_APP_START]: vi.fn().mockRejectedValue(new Error("Failed to start server")) }] });

    await start();

    expect(processEvents.exitCode).toBe(1);
  });

  it("leaves the exit code unset when the server starts", async () => {
    const { start, processEvents } = setup();

    await start();

    expect(processEvents.exitCode).toBeUndefined();
  });

  let startedServer: ServerType | undefined;
  function setup(input?: {
    beforeStart?: () => Promise<void>;
    beforeDispose?: () => Promise<void>;
    port?: number;
    initializers?: Array<{ [ON_APP_START]: () => Promise<void> }>;
  }) {
    const app = mock<Hono<any>>();
    const logger = mock<LoggerService>();
    const processEvents: EventEmitter & Pick<NodeJS.Process, "exitCode"> = Object.assign(new EventEmitter(), { exitCode: undefined });
    const container = mock<DependencyContainer>({
      resolveAll: vi.fn().mockReturnValue(input?.initializers ?? [])
    });

    const options = {
      port: input?.port ?? 0,
      beforeStart: input?.beforeStart,
      beforeDispose: input?.beforeDispose,
      container
    };

    const start = async () => {
      startedServer = await startServer(app, logger, processEvents, options);
      return startedServer;
    };

    return {
      app,
      logger,
      processEvents,
      start,
      container
    };
  }
});
