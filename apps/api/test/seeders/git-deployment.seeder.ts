import { faker } from "@faker-js/faker";

import type { AppOutput } from "@src/git-deployment/repositories/app/app.repository";
import type { AppBuildOutput } from "@src/git-deployment/repositories/app-build/app-build.repository";
import type { GithubInstallationOutput } from "@src/git-deployment/repositories/github-installation/github-installation.repository";
import type { RegistryCredentialOutput } from "@src/git-deployment/repositories/registry-credential/registry-credential.repository";
import type { GithubCommit, GithubRepository } from "@src/git-deployment/services/github/github.service";

export function createRepositoryName() {
  return `${faker.string.alphanumeric(8)}/${faker.string.alphanumeric(12)}`;
}

export function createApp(overrides: Partial<AppOutput> = {}): AppOutput {
  return {
    id: faker.string.uuid(),
    organizationId: faker.string.uuid(),
    projectId: faker.string.uuid(),
    userId: faker.string.uuid(),
    name: faker.word.noun(),
    repository: createRepositoryName(),
    githubInstallationId: faker.string.uuid(),
    productionBranch: "main",
    rootDirectory: null,
    preset: "node",
    port: faker.number.int({ min: 1024, max: 65535 }),
    cpu: 0.5,
    memory: "512Mi",
    storage: "1Gi",
    env: { NODE_ENV: "production" },
    autoDeploy: true,
    productionDeploymentRef: null,
    productionBuildId: null,
    productionUrl: null,
    registryCredentialId: null,
    createdAt: faker.date.recent(),
    updatedAt: faker.date.recent(),
    ...overrides
  };
}

export function createAppBuild(overrides: Partial<AppBuildOutput> = {}): AppBuildOutput {
  return {
    id: faker.string.uuid(),
    appId: faker.string.uuid(),
    trigger: "push",
    status: "queued",
    branch: "main",
    commitSha: faker.git.commitSha(),
    commitMessage: faker.git.commitMessage(),
    commitAuthor: faker.person.fullName(),
    image: null,
    buildRef: null,
    reportTokenHash: null,
    registrySecretHash: null,
    logs: "",
    logsReceivedBytes: 0,
    error: null,
    startedAt: null,
    finishedAt: null,
    createdAt: faker.date.recent(),
    updatedAt: faker.date.recent(),
    ...overrides
  };
}

export function createRegistryCredential(overrides: Partial<RegistryCredentialOutput> = {}): RegistryCredentialOutput {
  return {
    id: faker.string.uuid(),
    appId: faker.string.uuid(),
    secretHash: faker.string.hexadecimal({ length: 64, casing: "lower", prefix: "" }),
    createdAt: faker.date.recent(),
    revokedAt: null,
    ...overrides
  };
}

export function createGithubInstallation(overrides: Partial<GithubInstallationOutput> = {}): GithubInstallationOutput {
  return {
    id: faker.string.uuid(),
    organizationId: faker.string.uuid(),
    userId: faker.string.uuid(),
    installationId: faker.string.numeric(9),
    accountLogin: faker.internet.username(),
    accountType: "Organization",
    removedAt: null,
    createdAt: faker.date.recent(),
    updatedAt: faker.date.recent(),
    ...overrides
  };
}

export function createGithubCommit(overrides: Partial<GithubCommit> = {}): GithubCommit {
  return {
    sha: faker.git.commitSha(),
    message: faker.git.commitMessage(),
    author: faker.person.fullName(),
    ...overrides
  };
}

export function createGithubRepository(overrides: Partial<GithubRepository> = {}): GithubRepository {
  return {
    id: faker.string.numeric(9),
    fullName: createRepositoryName(),
    defaultBranch: "main",
    isPrivate: false,
    ...overrides
  };
}
