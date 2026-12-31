import { faker } from "@faker-js/faker";
import { container } from "tsyringe";

import type { ApiPgDatabase, ApiPgTables } from "@src/core";
import { POSTGRES_DB, resolveTable } from "@src/core";

type GithubInstallationInsert = ApiPgTables["GithubInstallations"]["$inferInsert"];
type AppInsert = ApiPgTables["Apps"]["$inferInsert"];
type AppBuildInsert = ApiPgTables["AppBuilds"]["$inferInsert"];
type RegistryCredentialInsert = ApiPgTables["RegistryCredentials"]["$inferInsert"];

export function createGithubInstallationId() {
  return faker.string.numeric({ length: 9, allowLeadingZeros: false });
}

export function createRepositoryName() {
  return `${faker.string.alphanumeric({ length: 10, casing: "lower" })}/${faker.string.alphanumeric({ length: 12, casing: "lower" })}`;
}

export async function seedGithubInstallation(overrides: Partial<GithubInstallationInsert> & Pick<GithubInstallationInsert, "organizationId">) {
  const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
  const [installation] = await db
    .insert(resolveTable("GithubInstallations"))
    .values({
      installationId: createGithubInstallationId(),
      accountLogin: faker.string.alphanumeric({ length: 12, casing: "lower" }),
      accountType: "Organization",
      ...overrides
    })
    .returning();

  return installation;
}

export async function seedApp(overrides: Partial<AppInsert> & Pick<AppInsert, "organizationId" | "userId">) {
  const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
  const [app] = await db
    .insert(resolveTable("Apps"))
    .values({
      name: faker.string.alphanumeric({ length: 12, casing: "lower" }),
      repository: createRepositoryName(),
      productionBranch: "main",
      preset: "node",
      port: 8080,
      cpu: 0.5,
      memory: "512Mi",
      storage: "1Gi",
      ...overrides
    })
    .returning();

  return app;
}

export async function seedAppBuild(overrides: Partial<AppBuildInsert> & Pick<AppBuildInsert, "appId">) {
  const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
  const [build] = await db
    .insert(resolveTable("AppBuilds"))
    .values({
      trigger: "import",
      status: "queued",
      branch: "main",
      commitSha: faker.git.commitSha(),
      commitMessage: faker.git.commitMessage(),
      commitAuthor: faker.person.fullName(),
      ...overrides
    })
    .returning();

  return build;
}

export async function seedRegistryCredential(overrides: Partial<RegistryCredentialInsert> & Pick<RegistryCredentialInsert, "appId">) {
  const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
  const [credential] = await db
    .insert(resolveTable("RegistryCredentials"))
    .values({ secretHash: faker.string.hexadecimal({ length: 64, casing: "lower", prefix: "" }), ...overrides })
    .returning();

  return credential;
}
