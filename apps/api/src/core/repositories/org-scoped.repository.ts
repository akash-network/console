import { and, eq } from "drizzle-orm";
import type { PgColumn, PgTableWithColumns } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm/sql/sql";
import createError from "http-errors";

import type { ApiPgDatabase, TxService } from "@src/core";
import {
  type AbilityParams,
  type BaseRecordInput,
  type BaseRecordOutput,
  BaseRepository,
  type MutationOptions,
  type TableNameInSchema
} from "@src/core/repositories/base.repository";
import type { UnscopedReason } from "@src/core/repositories/unscoped-reasons";
import type { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { Projects } from "@src/organization/model-schemas/project/project.schema";
import type { OrganizationContext } from "@src/organization/types/organization-context";

export const ORGANIZATION_FORBIDDEN_ERROR_CODE = "organization_forbidden";

type OrganizationScopedTable = PgTableWithColumns<any> & { organizationId: PgColumn };

type OrganizationAttributed = { organizationId?: string | null };

type OrganizationFiled = { organizationId: string };

/** What a caller writes to a table that refuses rows without an organization: the repository fills in the active one. */
export type OrganizationFiledOnWrite<T extends OrganizationFiled> = Omit<T, "organizationId"> & OrganizationAttributed;

type ProjectAttributed = { projectId?: string | null };

/** Narrows queries and holds writes to the active organization; `unscoped` is the only way out. */
export abstract class OrgScopedRepository<
  T extends OrganizationScopedTable,
  Input extends BaseRecordInput<string | number>,
  Output extends BaseRecordOutput<string | number>
> extends BaseRepository<T, Input, Output> {
  #unscopedReason?: UnscopedReason;

  protected constructor(
    pg: ApiPgDatabase,
    table: T,
    txManager: TxService,
    protected readonly executionContextService: ExecutionContextService,
    entityName: string,
    tableName: TableNameInSchema<T>
  ) {
    super(pg, table, txManager, entityName, tableName);
  }

  protected abstract newInstance(): this;

  accessibleBy(...abilityParams: AbilityParams): this {
    return this.#copy().withAbility(...abilityParams);
  }

  unscoped(reason: UnscopedReason): this {
    const repository = this.#copy();
    repository.#unscopedReason = reason;

    return repository;
  }

  /** A copy that keeps the scope and the ability, for a subclass adding a mode of its own. */
  protected copy(): this {
    return this.#copy();
  }

  async create(input: Input): Promise<Output> {
    return await super.create(await this.attributeToOrganization(input));
  }

  /** The organization a scoped query is narrowed to, absent outside a request's organization and on an unscoped repository. */
  protected get scopedOrganizationId(): string | undefined {
    return this.#organizationContext?.organizationId;
  }

  protected whereInOrganization(where: SQL | undefined): SQL | undefined {
    const organizationId = this.scopedOrganizationId;

    return organizationId ? and(where, eq(this.table.organizationId, organizationId)) : where;
  }

  protected whereAccessibleBy(where: SQL | undefined): SQL | undefined {
    return super.whereAccessibleBy(this.whereInOrganization(where));
  }

  /** Tables whose rows belong to a project override this, so a row written without one lands in its organization's default project. */
  protected get filesIntoProjects(): boolean {
    return false;
  }

  protected async attributeToOrganization<V extends object>(values: V): Promise<V & OrganizationAttributed> {
    const context = this.#organizationContext;
    const organizationId = (values as OrganizationAttributed).organizationId ?? context?.organizationId;

    if (context) {
      this.#assertActiveOrganization(organizationId, context);
    }

    if (!organizationId) return values;

    return { ...values, organizationId, ...(await this.#defaultProjectUnlessNamed(values, organizationId)) };
  }

  /** For tables that refuse rows without an organization, so a write with none to file into fails before it reaches the database. */
  protected async attributeToRequiredOrganization<V extends object>(values: V): Promise<V & OrganizationFiled> {
    const attributed = await this.attributeToOrganization(values);

    if (!isOrganizationFiled(attributed)) {
      throw new Error(`A ${this.entityName} must belong to an organization`);
    }

    return attributed;
  }

  /** A write or conflict re-read that came back empty hit a row outside the active organization or the caller's rules. */
  protected requireWrittenRow<R>(row: R | undefined): R {
    if (!row) {
      throw this.#forbiddenOrganization();
    }

    return row;
  }

  protected async updateWhere(where: SQL | undefined, payload: Partial<Input>, options?: MutationOptions) {
    if (this.#organizationContext && (payload as OrganizationAttributed).organizationId !== undefined) {
      throw this.#forbiddenOrganization();
    }

    return await super.updateWhere(where, payload, options);
  }

  get #organizationContext(): OrganizationContext | undefined {
    if (this.#unscopedReason || !this.executionContextService.hasContext()) return undefined;

    return this.executionContextService.get("ORGANIZATION_CONTEXT");
  }

  async #defaultProjectUnlessNamed(values: object, organizationId: string): Promise<{ projectId?: string }> {
    if (!this.filesIntoProjects || (values as ProjectAttributed).projectId) return {};

    const [project] = await this.cursor
      .select({ id: Projects.id })
      .from(Projects)
      .where(and(eq(Projects.organizationId, organizationId), eq(Projects.isDefault, true)))
      .limit(1);

    return project ? { projectId: project.id } : {};
  }

  #assertActiveOrganization(organizationId: string | null | undefined, context: OrganizationContext) {
    if (organizationId !== context.organizationId) {
      throw this.#forbiddenOrganization();
    }
  }

  #forbiddenOrganization() {
    return createError(403, "Writes are limited to the active organization", { errorCode: ORGANIZATION_FORBIDDEN_ERROR_CODE });
  }

  #copy(): this {
    const repository = this.newInstance();
    repository.#unscopedReason = this.#unscopedReason;

    return this.abilityParams ? repository.withAbility(...this.abilityParams) : repository;
  }
}

function isOrganizationFiled<V extends OrganizationAttributed>(values: V): values is V & OrganizationFiled {
  return !!values.organizationId;
}
