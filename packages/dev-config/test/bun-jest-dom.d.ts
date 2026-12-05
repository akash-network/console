/**
 * jest-dom's matchers (`toBeInTheDocument()` and the rest) on bun:test's `expect`. jest-dom ships these types as
 * types/bun.d.ts but doesn't export them yet, so this is the same declaration. Workspaces with DOM specs list this file
 * in their tsconfig `files`.
 */
import type { expect } from "bun:test";

import type { TestingLibraryMatchers } from "@testing-library/jest-dom/matchers";

declare module "bun:test" {
  interface Matchers<T> extends TestingLibraryMatchers<ReturnType<typeof expect.stringContaining>, T> {}
}
