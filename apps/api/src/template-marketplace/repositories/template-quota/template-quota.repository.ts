import { and, count, eq, ne } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { TxService } from "@src/core/services";

export type StoredTemplateCounts = { templates: number; versions: number };

@singleton()
export class TemplateQuotaRepository {
  constructor(
    @InjectPg() private readonly pg: ApiPgDatabase,
    @InjectPgTable("Templates") private readonly templates: ApiPgTables["Templates"],
    @InjectPgTable("TemplateVersions") private readonly versions: ApiPgTables["TemplateVersions"],
    private readonly txManager: TxService
  ) {}

  get #cursor() {
    return this.txManager.getPgTx() || this.pg;
  }

  /** A removed template keeps an emptied row so its link can say it was removed, and holds nothing worth counting. */
  async countStored(organizationId: string): Promise<StoredTemplateCounts> {
    const isKept = and(eq(this.templates.organizationId, organizationId), ne(this.templates.moderationStatus, "removed"));
    const [templates] = await this.#cursor.select({ count: count() }).from(this.templates).where(isKept);
    const [versions] = await this.#cursor
      .select({ count: count() })
      .from(this.versions)
      .innerJoin(this.templates, eq(this.templates.id, this.versions.templateId))
      .where(isKept);

    return { templates: templates.count, versions: versions.count };
  }
}
