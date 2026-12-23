# Contribution Guidelines

This file aggregates all RFC (Request for Comments) contribution guidelines that have landed.

## General Project Description

This is a **monorepo** project using **npm workspaces**. All projects use **strict TypeScript** configuration (`"strict": true` in all `tsconfig.json` files), ensuring type safety across the entire codebase.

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
1. `npm test` (the app's full suite: unit, plus integration and functional where the app has them)
2. `npm run lint -- --quiet`
3. `npx tsc --noEmit`
4. The mutation check on the changed lines (see [Mutation Testing](#mutation-testing))

#### Unit Tests

All applications and packages use **Vitest** for unit testing.

**In applications:**
```bash
# Run all unit tests
cd apps/<app-name>
npm run test:unit

# Run with watch mode
npm run test:unit -- --watch
```

**In packages:**
```bash
# Run tests for all packages
npm run test -w ./packages

# Run tests for a specific package
cd packages/<package-name>
npm test
```

#### Integration Tests

Integration tests run against real infrastructure (database, etc.) and are currently used in `apps/api`.

- **Naming**: `*.integration.ts` (colocated next to source files, like unit tests)
- **Running**:
  ```bash
  cd apps/api
  npm run test:integration
  ```
- **Setup**: Requires Docker services running via `npm run test:ci-setup`
- **Vitest project**: Configured as a separate `integration` project in `vitest.config.ts` with its own setup files and extended timeouts (60s test, 60s hook)

#### Functional Tests

Functional tests are available in `apps/api`, `apps/notifications`, `apps/provider-proxy`:

```bash
cd apps/<app-name>
npm run test:functional

# With watch mode
npm run test:functional -- --watch
```

**CI Setup/Teardown for Functional Tests:**

Some services require Docker services to be running before functional tests can execute. These services provide `test:ci-setup` and `test:ci-teardown` scripts:

- **`apps/api`**:
  ```bash
  cd apps/api
  npm run test:ci-setup    # Start required Docker services
  npm run test:functional # Run functional tests
  npm run test:ci-teardown # Stop Docker services
  ```

- **`apps/notifications`**:
  ```bash
  cd apps/notifications
  npm run test:ci-setup     # Start database service
  npm run test:functional  # Run functional tests
  npm run test:ci-teardown # Stop Docker services
  ```

These scripts use Docker Compose (`dc`) to manage test dependencies. The setup script starts services in detached mode (`-d`), and teardown stops all services.

#### End-to-End (E2E) Tests

E2E tests are available in `apps/api`, `apps/deploy-web`, `apps/provider-proxy`:

```bash
cd apps/deploy-web
npm run test:e2e
```

E2E tests in deploy-web require:
- Playwright browsers installed: `npx playwright install`
- Test environment variables configured in `env/.env.test` file (see app-specific documentation)

#### Browser Tests

`apps/stats-web` runs its pages in Chromium against a stand-in API (`tests/browser/api-stub`). CI runs them on every pull request that changes the app, and they need no Docker services:

```bash
cd apps/stats-web
npx playwright install chromium
npm run test:browser
```

`npm run test:full-stack` runs the explorer pages over the real chain-indexer (sync, jobs and API) on recorded mainnet blocks, and needs Postgres on `localhost:5432` (`postgres`/`password`, or set `FULL_STACK_POSTGRES_URI`). When the indexer asks its node something new, the run fails with `Not recorded`: run it once with `RECORD_CHAIN_FROM=<public mainnet RPC>` and commit the updated recording. Public nodes drop old state after about three weeks; from then on, move the heights in `tests/full-stack/recorded-chain.ts` to recent blocks that hold a `cosmos.gov.v1beta1` Yes vote, a transfer to one of the chains `explorer.spec.ts` names and a failed transaction, point `PROPOSAL_HEIGHT` and `BROWSED_ACCOUNT` at that vote's proposal and voter, and record twice: the first run fails with no tests found because they read the recording it has yet to write, and the second adds what the pages ask.

#### Running All Tests

To run the app's full suite (unit, plus integration and functional where the app has them):
```bash
cd apps/<app-name>
npm test
```

#### Mutation Testing

CI runs Stryker on the lines a PR changes in each app and fails when the mutation score drops below 80% (`MUTATION_MIN_SCORE` in `.github/workflows/reusable-validate-app.yml`). Run it locally before the first push and add tests for surviving mutants, rather than waiting for CI to find the gap:

```bash
# From the repo root: prints the mutate, testFiles and testEnv values for the branch
node script/mutation-targets.mjs apps/<app-name> origin/main

cd apps/<app-name>
env <testEnv> npx stryker run ../../stryker.config.mjs --mutate '<mutate>' --testFiles '<testFiles>'

# The score CI gates on (killed over reached mutants), which differs from the one Stryker prints
node ../../script/mutation-report.mjs reports/mutation/mutation.json --min 80
```

### Linting

ESLint config lives in `packages/dev-config`, with custom rules in `eslint-plugin-akash` (e.g. `akash/operation-id-format`). On commit, `lint-staged`/`husky` runs ESLint and secretlint, whose `akash-no-mnemonic` rule blocks committed mnemonics.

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
- **Mocking**: Use `vitest-mock-extended` (`mock()`, `MockProxy<T>`)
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
