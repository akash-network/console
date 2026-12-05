/**
 * bun-types checks `toEqual(expected)` and its kin against the received type. vitest typed `expected` loosely, and the
 * specs lean on that: partial objects, matchers nested in arrays, `undefined` against optional fields, a `toSatisfy`
 * predicate that names the type it expects (e.g. of a rejection). These overloads
 * restore vitest's typing; the comparison at run time is unchanged. Every workspace gets this file through the `files`
 * entry of the dev-config base tsconfigs, and with it the `bun:test` declarations. It loads bun-types/test alone: the
 * whole of bun-types (as @types/bun installs it) would replace Node's globals, such as Request, in code that runs on Node.
 *
 * `each` gets the same treatment: bun infers an object row with a `const` type parameter, so its literals turn readonly
 * and no longer fit the mutable types the code under test takes. vitest inferred rows without `const`; the overloads
 * below do the same for object rows (array rows still go to bun's own overloads, which spread them).
 */
/// <reference types="bun-types/test" />

import "bun:test";

declare module "bun:test" {
  // An augmentation repeats the interface's type parameters, used or not.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface Matchers<T> {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toStrictEqual(expected: unknown): void;
    toContainEqual(expected: unknown): void;
    toContain(expected: unknown): void;
    toSatisfy<E>(predicate: (value: E) => boolean): void;
  }

  // An augmentation repeats bun's type parameters verbatim, used or not.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface Test<T extends ReadonlyArray<unknown>> {
    each<Row extends Record<string, unknown>>(table: readonly Row[]): Test<[Row]>;
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars, @typescript-eslint/no-explicit-any
  interface Describe<T extends Readonly<any[]>> {
    each<Row extends Record<string, unknown>>(table: readonly Row[]): Describe<[Row]>;
  }
}
