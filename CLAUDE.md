# Contribution Guidelines

This file aggregates all RFC (Request for Comments) contribution guidelines that have landed.

## General Project Description

This is a **monorepo** project using **bun workspaces** (bun is the package manager and script runner; `bun.lock`). All projects use **strict TypeScript** configuration (`"strict": true` in all `tsconfig.json` files), ensuring type safety across the entire codebase.

### Project Structure

The monorepo contains multiple applications and shared packages:

**Applications:**
- `apps/api` - Hono + OpenAPI REST API with tsyringe DI
- `apps/deploy-web` - Next.js frontend for deploying on Akash Network
- `apps/stats-web` - Next.js frontend for network statistics
- `apps/indexer` - Node.js blockchain indexer (Hono, no DI)
- `apps/notifications` - NestJS service for handling notifications (NestJS built-in DI)
- `apps/log-collector` - Standalone log collector (vanilla Node.js + tsyringe)
- `apps/provider-inventory` - Provider inventory service for bid screening (read-side pre-filter fed by a streamer)
- `apps/provider-proxy` - Hono service for proxying requests to providers (manual factory DI)
- `apps/tx-signer` - Internal transaction signing service (Hono + tsyringe)

**Shared Packages:**
- `packages/console-api-types` - Generated types and operations table for the console API
- `packages/database` - Database shared package (Drizzle ORM schemas)
- `packages/dev-config` - Shared ESLint, TypeScript, and Prettier configs
- `packages/docker` - Docker build utilities
- `packages/drizzle-ability` - Turns CASL ability rules into Drizzle where clauses
- `packages/env-loader` - Environment variable loading (uses `@dotenvx/dotenvx`)
- `packages/http-sdk` - HTTP client SDK
- `packages/instrumentation` - OpenTelemetry instrumentation setup
- `packages/logging` - Logging utilities (Pino-based `LoggerService`)
- `packages/net` - Blockchain Network utilities
- `packages/network-store` - Network state management
- `packages/openapi-sdk` - Typed OpenAPI client runtime (Proxy-based `createApi`)
- `packages/react-query-proxy` - React Query wrapper utilities
- `packages/react-query-sdk` - React Query SDK for console services
- `packages/releaser` - Release management utilities
- `packages/ui` - Shared UI components

### Running Tests

Before pushing, run these in the affected app:
1. `bun run test` (the app's full suite: unit, plus integration and functional where the app has them)
2. `bun run lint --quiet`
3. `bunx tsc --noEmit`
4. The mutation check on the changed lines (see [Mutation Testing](#mutation-testing))

#### Unit Tests

Unit tests run on **`bun test`** (the pinned canary, through `script/bun-canary`). Specs import from `bun:test` (`describe`, `it`, `expect`, `vi`); a spec that uses `vi.mock`/`vi.hoisted` imports from `vitest` instead, which bun maps to `bun:test`. The suites that need Postgres (integration, functional) and Stryker's mutation runs still run on **Vitest** in the workspaces that have a `vitest.config.ts` (api, deploy-web, notifications, provider-inventory, provider-proxy, tx-signer). It loads `bun:test` through an alias, so a unit spec there must pass on both. The other workspaces run on bun only.

- **Engine differences.** `bun test` runs specs on JavaScriptCore, and production runs on Node. A spec that asserts Node's own output (date formatting through `Intl`, timezone names, error message text) goes in its app's `bunfig.toml` under `pathIgnorePatterns`, and vitest runs it on Node (`unit-node` in `apps/api`). `packages/dev-config/test/bun-node-parity.plugin.ts` makes modules load as they do on Node: legacy decorator metadata, nock over https, and the Node builds of jose and stripe.
- **deploy-web shares one window per worker.** Its jsdom suite runs with `--no-isolate`, as vitest ran it with `isolate: false`: `tests/unit/setup.ts` cleans up the DOM, timers and URL after each test, and a spec must not leave other global state behind. Both runners use the root jsdom 20.
- **Types.** `bun:test` types come from `bun-types/test` alone, through `packages/dev-config/test/bun-test-matchers.d.ts`, which the dev-config base tsconfigs list in `files`. Don't add `@types/bun`: its globals (such as `Request`) replace Node's in code that runs on Node. DOM workspaces also list `bun-jest-dom.d.ts` for jest-dom's matchers.

**In applications:**
```bash
# Run all unit tests
cd apps/<app-name>
bun run test:unit
```

**In packages:**
```bash
# Run tests for all packages
bun run --filter './packages/*' test

# Run tests for a specific package
cd packages/<package-name>
bun run test
```

#### Integration Tests

Integration tests run against real infrastructure (database, etc.) and are currently used in `apps/api`.

- **Naming**: `*.integration.ts` (colocated next to source files, like unit tests)
- **Running**:
  ```bash
  cd apps/api
  bun run test:integration
  ```
- **Setup**: Requires Docker services running via `bun run test:ci-setup`
- **Vitest project**: Configured as a separate `integration` project in `vitest.config.ts` with its own setup files and extended timeouts (60s test, 60s hook)

#### Functional Tests

Functional tests are available in `apps/api`, `apps/notifications`, `apps/provider-proxy`:

```bash
cd apps/<app-name>
bun run test:functional

# With watch mode
bun run test:functional --watch
```

**CI Setup/Teardown for Functional Tests:**

Some services require Docker services to be running before functional tests can execute. These services provide `test:ci-setup` and `test:ci-teardown` scripts:

- **`apps/api`**:
  ```bash
  cd apps/api
  bun run test:ci-setup    # Start required Docker services
  bun run test:functional # Run functional tests
  bun run test:ci-teardown # Stop Docker services
  ```

- **`apps/notifications`**:
  ```bash
  cd apps/notifications
  bun run test:ci-setup     # Start database service
  bun run test:functional  # Run functional tests
  bun run test:ci-teardown # Stop Docker services
  ```

These scripts use Docker Compose (`dc`) to manage test dependencies. The setup script starts services in detached mode (`-d`), and teardown stops all services.

#### End-to-End (E2E) Tests

E2E tests are available in `apps/api`, `apps/deploy-web`, `apps/provider-proxy`:

```bash
cd apps/deploy-web
bun run test:e2e
```

E2E tests in deploy-web require:
- Playwright browsers installed: `bunx playwright install`
- Test environment variables configured in `env/.env.test` file (see app-specific documentation)

#### Running All Tests

To run the app's full suite (unit, plus integration and functional where the app has them):
```bash
cd apps/<app-name>
bun run test
```

#### Mutation Testing

CI runs Stryker on the lines a PR changes in each app and fails when the mutation score drops below 80% (`MUTATION_MIN_SCORE` in `.github/workflows/reusable-validate-app.yml`). Run it locally before the first push and add tests for surviving mutants, rather than waiting for CI to find the gap:

```bash
# From the repo root: prints the mutate, testFiles and testEnv values for the branch
node script/mutation-targets.mjs apps/<app-name> origin/main

cd apps/<app-name>
env <testEnv> bunx stryker run ../../stryker.config.mjs --mutate '<mutate>' --testFiles '<testFiles>'

# The score CI gates on (killed over reached mutants), which differs from the one Stryker prints
node ../../script/mutation-report.mjs reports/mutation/mutation.json --min 80
```

### Linting

`bun lint` (the pinned canary, `script/bun-canary lint`) runs the ESLint flat configs: the shared ones in `packages/dev-config`, each workspace's `eslint.config.mjs`, and the custom rules in `eslint-plugin-akash` (e.g. `akash/operation-id-format`). `bun fmt` formats with the settings in the root `.prettierrc.js`, the only format config in the repo. On commit, `lint-staged`/`husky` runs `bun lint --fix`, `bun fmt` and secretlint (whose `akash-no-mnemonic` rule blocks committed mnemonics) on the staged files.

### Commits

The project uses **semantic release** with **conventional commits** for automated versioning and changelog generation. All commit messages **must comply with the rules defined in `.commitlintrc.json`**.

## Dependency Injection

Most backend apps use **tsyringe** for DI. The exception is `apps/notifications` (NestJS built-in DI) and `apps/indexer` (no DI — direct imports).

- Use `@singleton()` for stateless services, `@scoped(Lifecycle.ResolutionScoped)` for request-scoped services
- Register providers in `src/providers/` files that are imported for side effects during bootstrap
- Resolve services from the container via `container.resolve(ServiceClass)` in route handlers

## Routing Pattern (apps/api)

Routes use **Hono** with `@hono/zod-openapi` for type-safe, OpenAPI-documented endpoints:

```typescript
import { createRoute } from "@src/core/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";

const myRouter = new OpenApiHonoHandler();

const myRoute = createRoute({
  method: "get",
  path: "/v1/example",
  tags: ["Example"],
  security: SECURITY_BEARER_OR_API_KEY,
  responses: { 200: { description: "Success", content: { "application/json": { schema: MyResponseSchema } } } }
});

myRouter.openapi(myRoute, async function routeGetExample(c) {
  return c.json(await container.resolve(MyController).getExample(), 200);
});
```

- Always use `createRoute` from `@src/core/lib/create-route/create-route` (wraps `@hono/zod-openapi` with cache-control and body-limit middleware)
- Always use `OpenApiHonoHandler` (wraps `OpenAPIHono` with centralized error handling)
- Route handlers resolve controllers from the tsyringe container
- Error responses use the `http-errors` package, not custom error classes

## Data Access (apps/api)

- Repositories extend `BaseRepository<T, Input, Output>` from `@src/core/repositories/base.repository`
- Built-in CRUD, pagination, CASL ability-based row filtering, and Drizzle ORM transaction support
- Use `DrizzleAbility` for authorization at the data layer

## Test File Conventions

- **Naming**: `*.spec.ts` (not `*.test.ts`)
- **Location**: Colocated next to source files (not in `__tests__/` directories)
- **Mocking**: Use `mock()`, `mockDeep()` and `MockProxy<T>` from `@akashnetwork/dev-config/test/mock`
- **Environment**: `@akashnetwork/env-loader` loads vars from `env/.env.*.test` files

## `setup` function instead of `beforeEach` in unit & service level tests

See detailed guidelines:
@./.claude/instructions/setup-function-instead-of-beforeeach-in-unit-service-level-tests.md

## Use `LoggerService` instead of `console.log/warn/error`

See detailed guidelines:
@./.claude/instructions/use-logger-service-instead-of-console.md

## Clean Code Over Comments

See detailed guidelines:
@./.claude/instructions/clean-code-over-comments.md

## Commit and PR Conventions

See detailed guidelines:
@./.claude/instructions/commit-and-pr-conventions.md

## Use `mock<T>()` instead of `as unknown as <Type>` in tests

See detailed guidelines:
@./.claude/instructions/use-mock-instead-of-as-unknown-as-in-tests.md

## Prefer pg-boss over cron jobs for double writes and time-specific executions

See detailed guidelines:
@./.claude/instructions/prefer-pg-boss-over-cron-jobs.md

## Writing Tests

Always use the `/console-tests` skill when writing, fixing, reviewing, or refactoring tests in this repo.

## PR CI checks

You are NOT ALLOWED to add any `ignore-*` label (e.g. `ignore-sonar`, `ignore-lint`, `ignore-tests`, `ignore-security`) to a PR. These labels bypass CI checks and must only be applied by a human reviewer with explicit justification. If a CI check is failing, fix the underlying issue instead of suppressing it.
