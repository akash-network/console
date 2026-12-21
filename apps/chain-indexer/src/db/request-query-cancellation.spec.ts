import type postgres from "postgres";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { cancelOnRequestAbort, runWithRequestSignal } from "@src/db/request-query-cancellation";

describe(cancelOnRequestAbort.name, () => {
  it("binds a query sent inside a request to the request's signal", () => {
    const { client, query } = setup();
    const signal = new AbortController().signal;

    const sent = runWithRequestSignal(signal, () => client.unsafe("SELECT 1", [1]));

    expect(sent).toBe(query);
    expect(query.signal).toHaveBeenCalledWith(signal);
  });

  it("passes the query text and parameters through unchanged", () => {
    const { client, unsafe } = setup();

    client.unsafe("SELECT $1", [7]);

    expect(unsafe).toHaveBeenCalledWith("SELECT $1", [7]);
  });

  it("binds a query sent outside any request to no signal", () => {
    const { client, query } = setup();

    client.unsafe("SELECT 1");

    expect(query.signal).toHaveBeenCalledWith(undefined);
  });

  it("binds the queries of a transaction and of its savepoints to the request's signal", async () => {
    const { client, query } = setup();
    const signal = new AbortController().signal;

    await runWithRequestSignal(signal, () =>
      client.begin(async transaction => {
        transaction.unsafe("SELECT 1");
        await transaction.savepoint(async savepoint => savepoint.unsafe("SELECT 2"));
      })
    );

    expect(query.signal).toHaveBeenCalledTimes(2);
    expect(query.signal).toHaveBeenNthCalledWith(1, signal);
    expect(query.signal).toHaveBeenNthCalledWith(2, signal);
  });

  it("passes the options of a transaction through", async () => {
    const { client, begin } = setup();

    await client.begin("read only", async () => undefined);

    expect(begin).toHaveBeenCalledWith("read only", expect.any(Function));
  });

  it("hands the callback of any other method its arguments as they are", async () => {
    const { client } = setup();
    const onNotify = vi.fn();

    await client.listen("deployments", onNotify);

    expect(onNotify).toHaveBeenCalledWith("payload");
  });

  it("leaves every other method and property of the client as it is", async () => {
    const { client, end } = setup();

    await client.end({ timeout: 5 });

    expect(end).toHaveBeenCalledWith({ timeout: 5 });
    expect(client.options.max).toBe(10);
  });

  function setup() {
    const query = mock<postgres.PendingQuery<postgres.Row[]>>();
    query.signal.mockReturnValue(query);
    const unsafe = vi.fn(() => query);
    const end = vi.fn(async () => undefined);
    const scoped = () => ({ unsafe, savepoint: vi.fn(async (run: (scope: unknown) => unknown) => run(scoped())) });
    const begin = vi.fn(async (...args: unknown[]) => (args[args.length - 1] as (scope: unknown) => unknown)(scoped()));
    const listen = vi.fn(async (_channel: string, onNotify: (payload: string) => void) => {
      onNotify("payload");
      return mock<postgres.ListenMeta>();
    });
    const client = cancelOnRequestAbort(mock<postgres.Sql>({ unsafe, begin, end, listen, options: { max: 10 } }));
    return { client, query, unsafe, begin, end, listen };
  }
});
