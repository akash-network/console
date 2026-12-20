import { sql } from "drizzle-orm";
import { boolean, doublePrecision, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";

import { Organizations } from "@src/organization/model-schemas/organization/organization.schema";
import { Projects } from "@src/organization/model-schemas/project/project.schema";
import { Users } from "@src/user/model-schemas";
import { GithubInstallations } from "../github-installation/github-installation.schema";

export const MAX_APP_NAME_LENGTH = 100;
export const MAX_REPOSITORY_NAME_LENGTH = 200;
export const MAX_BRANCH_NAME_LENGTH = 255;
export const MAX_ROOT_DIRECTORY_LENGTH = 256;

export const Apps = pgTable(
  "apps",
  {
    id: uuid("id")
      .primaryKey()
      .notNull()
      .default(sql`uuid_generate_v4()`),
    organizationId: uuid("organization_id")
      .references(() => Organizations.id, { onDelete: "cascade" })
      .notNull(),
    projectId: uuid("project_id"),
    /** The member whose deploy rights every build and deploy of this App runs with. */
    userId: uuid("user_id")
      .references(() => Users.id, { onDelete: "cascade" })
      .notNull(),
    name: varchar("name", { length: MAX_APP_NAME_LENGTH }).notNull(),
    /** `owner/name` on GitHub. */
    repository: varchar("repository", { length: MAX_REPOSITORY_NAME_LENGTH }).notNull(),
    /** Null for a public repository imported by its URL, which Console reads without an installation and gets no push events for. */
    githubInstallationId: uuid("github_installation_id").references(() => GithubInstallations.id, { onDelete: "set null" }),
    productionBranch: varchar("production_branch", { length: MAX_BRANCH_NAME_LENGTH }).notNull(),
    /** The folder of the repository the App is built from, relative and without `..`. Null for the repository root. */
    rootDirectory: varchar("root_directory", { length: MAX_ROOT_DIRECTORY_LENGTH }),
    preset: varchar("preset", { length: 50 }),
    port: integer("port").notNull(),
    cpu: doublePrecision("cpu").notNull(),
    memory: varchar("memory", { length: 20 }).notNull(),
    storage: varchar("storage", { length: 20 }).notNull(),
    env: jsonb("env").$type<Record<string, string>>().notNull().default({}),
    autoDeploy: boolean("auto_deploy").notNull().default(true),
    /** What the runtime calls the production deployment: a dseq on Akash. Null until the first deploy. */
    productionDeploymentRef: varchar("production_deployment_ref", { length: 100 }),
    productionBuildId: uuid("production_build_id"),
    productionUrl: text("production_url"),
    /** The pull credential Console wrote into the production deployment last; every other credential of the App is revoked. */
    registryCredentialId: uuid("registry_credential_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
  },
  table => ({
    organizationIdProjectIdIdx: index("apps_organization_id_project_id_idx").on(table.organizationId, table.projectId),
    repositoryIdx: index("apps_repository_idx").on(table.repository),
    projectFk: foreignKey({
      name: "apps_organization_id_project_id_fk",
      columns: [table.organizationId, table.projectId],
      foreignColumns: [Projects.organizationId, Projects.id]
    })
  })
);
