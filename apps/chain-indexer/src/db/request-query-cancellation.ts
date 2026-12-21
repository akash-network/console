import { AsyncLocalStorage } from "node:async_hooks";
import type postgres from "postgres";

const requestSignal = new AsyncLocalStorage<AbortSignal>();

const SCOPED_CLIENT_METHODS = new Set<PropertyKey>(["begin", "savepoint"]);

type ClientMethod = (...args: unknown[]) => unknown;

export function runWithRequestSignal<T>(signal: AbortSignal, run: () => T): T {
  return requestSignal.run(signal, run);
}

/** Binds every query sent inside `runWithRequestSignal` to that signal, so an aborted request cancels its statement on the server instead of leaving it to its timeout. */
export function cancelOnRequestAbort<T extends object>(client: T): T {
  return new Proxy(client, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (property === "unsafe") {
        return (...args: unknown[]) => bindToRequestSignal(Reflect.apply(value as ClientMethod, target, args) as postgres.PendingQuery<postgres.Row[]>);
      }
      if (SCOPED_CLIENT_METHODS.has(property)) {
        return (...args: unknown[]) => Reflect.apply(value as ClientMethod, target, args.map(cancelScopedClientOnRequestAbort));
      }
      return value;
    }
  });
}

function cancelScopedClientOnRequestAbort(argument: unknown): unknown {
  if (typeof argument !== "function") {
    return argument;
  }
  return (scopedClient: object) => argument(cancelOnRequestAbort(scopedClient));
}

function bindToRequestSignal(query: postgres.PendingQuery<postgres.Row[]>): postgres.PendingQuery<postgres.Row[]> {
  return query.signal(requestSignal.getStore());
}
