import { expect, type Mock, mock as fn } from "bun:test";

/**
 * Typed object mocks for bun test, with the API the specs used from vitest-mock-extended: `mock<T>()`, `mockDeep<T>()`,
 * `mockFn<T>()` and `fn.calledWith(...args)`. A member you don't pass is created as a mock on first read.
 */

/** The function type bun:test's mock() accepts. */
type AnyFn = NonNullable<Parameters<typeof fn>[0]>;

export interface CalledWithMock<T extends AnyFn> extends Mock<T> {
  /** Answers calls whose arguments match: each argument is compared with ===, or with an expect.* matcher. The newest match wins. */
  calledWith(...args: unknown[]): Mock<T>;
  /**
   * Typed like vitest-mock-extended: against `Parameters<T>` and `ReturnType<T>`, which for an overloaded method are
   * its last overload. bun:test checks `fn` against every overload, so `async () => {}` no longer fits a repository
   * method that returns `Promise<void>` without options and `Promise<Output>` with them.
   */
  mockImplementation(fn: (...args: Parameters<T>) => ReturnType<T>): this;
  mockImplementationOnce(fn: (...args: Parameters<T>) => ReturnType<T>): this;
}

export type MockProxy<T> = { [K in keyof T]: T[K] extends AnyFn ? CalledWithMock<T[K]> & T[K] : T[K] } & T;

export type DeepMockProxy<T> = {
  [K in keyof T]: T[K] extends AnyFn ? CalledWithMock<T[K]> & T[K] & DeepMockProxy<T[K]> : T[K] extends object ? DeepMockProxy<T[K]> : T[K];
} & T;

/** Keys that must stay undefined: awaiting a mock must not treat it as a thenable, and expect must not take it for a mock or matcher. */
const IGNORED_KEYS = new Set<PropertyKey>(["then", "_isMockObject", "_isMockFunction", "asymmetricMatch", "$$typeof", "nodeType", "toJSON"]);

/** bun's expect.* matchers are tagged [object Expect…]; vitest's (when vitest runs a suite through its bun:test alias) carry asymmetricMatch */
const isMatcher = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  (Object.prototype.toString.call(value).startsWith("[object Expect") || typeof (value as { asymmetricMatch?: unknown }).asymmetricMatch === "function");

function argumentMatches(expected: unknown, actual: unknown) {
  if (!isMatcher(expected)) return Object.is(expected, actual) || expected === actual;
  try {
    expect(actual).toEqual(expected);
    return true;
  } catch {
    return false;
  }
}

type Case = { args: unknown[]; answer: Mock<AnyFn> };

function withCalledWith<T extends AnyFn>(target: Mock<T>): CalledWithMock<T> {
  let cases: Case[] = [];
  const dispatch = (...actual: unknown[]) => {
    const match = cases.find(({ args }) => args.every((arg, index) => argumentMatches(arg, actual[index])));
    return match?.answer(...actual);
  };
  return Object.assign(target, {
    calledWith(...args: unknown[]) {
      const answer = fn();
      if (target.getMockImplementation() !== dispatch) {
        target.mockImplementation(dispatch as T);
        cases = [];
      }
      cases.unshift({ args, answer });
      return answer;
    }
  }) as CalledWithMock<T>;
}

export function mockFn<T extends AnyFn = AnyFn>(): CalledWithMock<T> {
  return withCalledWith(fn() as unknown as Mock<T>);
}

/**
 * A callable mock whose missing members are deep mocks too. Bun's mock methods reject a Proxy as `this`, so the mock
 * itself stays a real mock and only its prototype is a Proxy, which creates the members it doesn't have yet.
 */
function deepMockFn(): CalledWithMock<AnyFn> {
  const target = mockFn();
  const prototype = Object.getPrototypeOf(target);
  Object.setPrototypeOf(
    target,
    new Proxy(prototype, {
      get(parent, key, receiver) {
        if (key in parent || typeof key === "symbol" || IGNORED_KEYS.has(key)) return Reflect.get(parent, key, receiver);
        const member = deepMockFn();
        Object.defineProperty(receiver, key, { value: member, configurable: true, writable: true, enumerable: true });
        return member;
      }
    })
  );
  return target;
}

function mockObject<T>(overrides: object, deep: boolean): T {
  const members = overrides as Record<PropertyKey, unknown>;
  const proxy = new Proxy(members, {
    get(target, key) {
      if (!(key in target)) {
        if (typeof key === "symbol" || IGNORED_KEYS.has(key)) return undefined;
        target[key] = deep ? deepMockFn() : mockFn();
      }
      const value = target[key];
      return target instanceof Date && typeof value === "function" ? value.bind(target) : value;
    }
  });
  for (const [key, value] of Object.entries(members)) {
    if (typeof value === "object" && value !== null && !(value instanceof Date) && Object.getPrototypeOf(value) === Object.prototype) {
      members[key] = mockObject(value, deep);
    }
  }
  return proxy as T;
}

/** An object of T whose methods are mocks; the members you pass are kept, and plain objects among them become mocks too. */
export function mock<T>(overrides: Partial<{ [K in keyof T]: unknown }> = {}): MockProxy<T> {
  return mockObject<MockProxy<T>>(overrides, false);
}

/** Like mock(), but reading any missing member, at any depth, gives a mock you can call or read further. */
export function mockDeep<T>(overrides: Partial<{ [K in keyof T]: unknown }> = {}): DeepMockProxy<T> {
  return mockObject<DeepMockProxy<T>>(overrides, true);
}
