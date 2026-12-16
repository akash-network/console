import type { paths } from "@akashnetwork/console-api-types";
import { faker } from "@faker-js/faker";

import type { App, AppBuild, RepositoryPreview } from "@src/components/apps/appBuild/appBuild";

export type AppBuildWithLogs = paths["/v1/apps/{id}/builds/{buildId}"]["get"]["responses"][200]["content"]["application/json"]["data"];

export const buildAppBuild = (overrides: Partial<AppBuild> = {}): AppBuild => {
  const startedAt = faker.date.recent();

  return {
    id: faker.string.uuid(),
    trigger: "push",
    status: "ready",
    branch: "main",
    commitSha: faker.git.commitSha(),
    commitMessage: faker.git.commitMessage(),
    commitAuthor: faker.person.fullName(),
    hasImage: true,
    isProduction: false,
    error: null,
    startedAt: startedAt.toISOString(),
    finishedAt: new Date(startedAt.getTime() + 90_000).toISOString(),
    createdAt: startedAt.toISOString(),
    ...overrides
  };
};

export const buildAppBuildWithLogs = (overrides: Partial<AppBuildWithLogs> = {}): AppBuildWithLogs => ({
  ...buildAppBuild(overrides),
  logs: faker.lorem.lines(3),
  ...overrides
});

export const buildApp = (overrides: Partial<App> = {}): App => {
  const name = overrides.name ?? faker.word.noun();
  const createdAt = faker.date.past().toISOString();

  return {
    id: faker.string.uuid(),
    projectId: null,
    name,
    repository: `${faker.internet.username()}/${name}`,
    repositoryAccess: "installation",
    productionBranch: "main",
    rootDirectory: null,
    preset: null,
    port: 8080,
    cpu: 0.5,
    memory: "512Mi",
    storage: "1Gi",
    autoDeploy: true,
    productionUrl: `https://${name}.example.com`,
    productionDeploymentId: faker.string.numeric(7),
    latestBuild: buildAppBuild({ isProduction: true }),
    createdAt,
    updatedAt: createdAt,
    ...overrides
  };
};

export const buildRepositoryPreview = (overrides: Partial<RepositoryPreview> = {}): RepositoryPreview => {
  const name = faker.word.noun();

  return {
    repository: `${faker.internet.username()}/${name}`,
    isPrivate: false,
    defaultBranch: "main",
    branches: ["main", "develop"],
    preset: { id: "node", label: "Node.js" },
    readiness: [],
    suggestedName: name,
    ...overrides
  };
};
