import { subject } from "@casl/ability";
import assert from "http-assert";
import createError from "http-errors";
import { singleton } from "tsyringe";

import { AuthService } from "@src/auth/services/auth.service";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { OrganizationType } from "@src/organization/model-schemas/organization/organization.schema";
import { summarizeTemplateHardware } from "@src/template/utils/template-hardware/template-hardware";
import { createTemplateRemovedError } from "@src/template-marketplace/lib/template-removed/template-removed-error";
import { findTemplateWriteRefusal, isInActiveOrganization } from "@src/template-marketplace/lib/template-write-access/template-write-access";
import { CommunityTemplateRepository, type PublisherCounts } from "@src/template-marketplace/repositories/community-template/community-template.repository";
import {
  MarketplaceTemplateRepository,
  type MarketplaceTemplateRow,
  type UserTemplateListRow
} from "@src/template-marketplace/repositories/marketplace-template/marketplace-template.repository";
import { TemplatePublisherRepository } from "@src/template-marketplace/repositories/template-publisher/template-publisher.repository";
import { TemplateRemovalRepository } from "@src/template-marketplace/repositories/template-removal/template-removal.repository";
import {
  NO_TEMPLATE_USAGE,
  TemplateUsageEventRepository,
  type TemplateUsageSummary
} from "@src/template-marketplace/repositories/template-usage-event/template-usage-event.repository";
import {
  type NewestTemplateVersion,
  type TemplateVersionOutput,
  TemplateVersionRepository,
  type TemplateVersionSummary
} from "@src/template-marketplace/repositories/template-version/template-version.repository";
import type { TemplateModerationStatus, TemplateVisibility } from "@src/user/model-schemas/template/template.schema";
import { UserTemplateRepository } from "@src/user/repositories/user-template/user-template.repository";

/** What the checks and staff found is null for everyone but the template's editors, since it can quote a variable or an image an earlier version held. */
export type PublishedTemplateVersion = TemplateVersionOutput;

type EditorOnlyVersionFields = Pick<TemplateVersionOutput, "checkResults" | "holdReasons" | "reviewedAt" | "reviewNote">;

const NO_EDITOR_ONLY_VERSION_FIELDS: EditorOnlyVersionFields = { checkResults: null, holdReasons: null, reviewedAt: null, reviewNote: null };

export interface MarketplaceTemplateOutput {
  id: string;
  title: string;
  summary: string | null;
  icon: string | null;
  categories: string[];
  visibility: TemplateVisibility;
  isListed: boolean;
  isOfficial: boolean;
  moderationStatus: TemplateModerationStatus;
  /** Withheld outside the template's organization, whose project layout is its own. */
  projectId: string | null;
  /** Withheld unless the caller may read the template it was copied from. */
  copiedFromId: string | null;
  /** Null once the template it was copied from is private, hidden or removed for the caller, so its title never outlives its page. */
  copiedFrom: { id: string; title: string } | null;
  createdAt: Date;
  updatedAt: Date;
  /** The first time the template went public through the publish gate, kept after it leaves public visibility. */
  publishedAt: Date | null;
  author: { username: string } | null;
  /** A personal organization's slug is derived from its owner's internal id, so it is withheld; the handle is null until the organization first publishes. */
  publisher: ({ name: string; slug: string | null; type: OrganizationType; handle: string | null } & PublisherCard) | null;
  /** Null only on a template an older API pod saved without a version, until it is saved again or healed. */
  currentVersion: PublishedTemplateVersion | null;
  canEdit: boolean;
  isFavorite: boolean;
  usage: TemplateUsageSummary & { favorites: number };
}

export type PublisherCard = { verified: boolean; memberSince: Date | null; counts: PublisherCounts };

const NOT_A_PUBLISHER_YET: PublisherCard = { verified: false, memberSince: null, counts: { templates: 0, deploys: 0 } };

export interface UserTemplateListItem
  extends Pick<
    UserTemplateListRow,
    | "id"
    | "title"
    | "summary"
    | "icon"
    | "categories"
    | "visibility"
    | "isListed"
    | "moderationStatus"
    | "projectId"
    | "copiedFromId"
    | "publishedAt"
    | "updatedAt"
    | "currentVersion"
  > {
  /** The newest version saved, whatever became of it, so an editor sees one that failed its checks or waits for review; null for members who cannot edit. */
  latestVersion: NewestTemplateVersion | null;
  lastEditedBy: { username: string } | null;
  canEdit: boolean;
  usage: Pick<TemplateUsageSummary, "deploys" | "lastDeployedAt">;
}

export type ListedTemplateVersion = TemplateVersionSummary & { deploys: number };

export type UserTemplateListQuery = { visibility?: TemplateVisibility; projectId?: string };

export type TemplateVersionSource = { templateId: string; title: string; version: number };

export const MAX_LISTED_USER_TEMPLATES = 200;

const VERSION_NOT_FOUND = "Template version not found";

function pickListedUsage({ deploys, lastDeployedAt }: TemplateUsageSummary): UserTemplateListItem["usage"] {
  return { deploys, lastDeployedAt };
}

@singleton()
export class MarketplaceTemplateService {
  constructor(
    private readonly marketplaceTemplateRepository: MarketplaceTemplateRepository,
    private readonly templateVersionRepository: TemplateVersionRepository,
    private readonly userTemplateRepository: UserTemplateRepository,
    private readonly authService: AuthService,
    private readonly executionContextService: ExecutionContextService,
    private readonly templateUsageEventRepository: TemplateUsageEventRepository,
    private readonly templateRemovalRepository: TemplateRemovalRepository,
    private readonly templatePublisherRepository: TemplatePublisherRepository,
    private readonly communityTemplateRepository: CommunityTemplateRepository
  ) {}

  /** Reads the version the readable row pointed at rather than the template's latest pointer, which a save that also hides the template may have moved since. */
  async getTemplate(id: string): Promise<MarketplaceTemplateOutput> {
    const template = await this.findReadable(id);
    const currentVersion = template.currentVersionId ? await this.templateVersionRepository.findById(template.currentVersionId) : undefined;
    const favoritingUserId = this.authService.safeCurrentUser?.userId;
    const copiedFrom = template.copiedFromId ? await this.#findReadableOrNone(template.copiedFromId) : undefined;
    const usages = await this.templateUsageEventRepository.summarize([id]);

    return {
      id: template.id,
      title: template.title,
      summary: template.summary,
      icon: template.icon,
      categories: template.categories,
      visibility: template.visibility,
      isListed: template.isListed,
      isOfficial: template.isOfficial,
      moderationStatus: template.moderationStatus,
      projectId: isInActiveOrganization(template, this.#activeOrganizationId) ? template.projectId : null,
      copiedFromId: copiedFrom?.id ?? null,
      copiedFrom: copiedFrom ? { id: copiedFrom.id, title: copiedFrom.title } : null,
      createdAt: template.createdAt,
      updatedAt: template.updatedAt,
      publishedAt: template.publishedAt,
      author: template.authorUsername ? { username: template.authorUsername } : null,
      publisher: template.publisher && {
        ...template.publisher,
        slug: template.publisher.type === "team" ? template.publisher.slug : null,
        ...(await this.#describePublisher(template.organizationId))
      },
      currentVersion: currentVersion ? this.#toPublishedVersion(currentVersion, template) : null,
      canEdit: this.#canEditInActiveOrganization(template),
      isFavorite: favoritingUserId ? await this.userTemplateRepository.isFavorite(id, favoritingUserId) : false,
      usage: { ...(usages.get(id) ?? NO_TEMPLATE_USAGE), favorites: await this.userTemplateRepository.countFavorites(id) }
    };
  }

  async #describePublisher(organizationId: string): Promise<PublisherCard> {
    const profile = await this.templatePublisherRepository.findProfileOfOrganization(organizationId);

    if (!profile) return NOT_A_PUBLISHER_YET;

    return {
      verified: profile.isVerified,
      memberSince: profile.memberSince,
      counts: await this.communityTemplateRepository.countOfPublisher(organizationId)
    };
  }

  async listInOrganization(query: UserTemplateListQuery): Promise<UserTemplateListItem[]> {
    const ability = this.authService.ability;
    const organizationId = this.#activeOrganizationId;

    if (!organizationId || !ability.can("read", "Template")) return [];

    const readableRepository = this.marketplaceTemplateRepository.accessibleBy(ability, "read");
    const rows = await readableRepository.listInOrganization({ ...query, organizationId, limit: MAX_LISTED_USER_TEMPLATES });
    const readableSourceIds = await readableRepository.findReadableIds([...new Set(rows.flatMap(row => row.copiedFromId ?? []))]);
    const usages = await this.templateUsageEventRepository.summarize(rows.map(row => row.id));
    const editableIds = rows.filter(row => this.#canEditInActiveOrganization(row)).map(row => row.id);
    const newestVersions = await this.templateVersionRepository.findNewestOf(editableIds);

    return rows.map(row => ({
      id: row.id,
      title: row.title,
      summary: row.summary,
      icon: row.icon,
      categories: row.categories,
      visibility: row.visibility,
      isListed: row.isListed,
      moderationStatus: row.moderationStatus,
      projectId: row.projectId,
      copiedFromId: row.copiedFromId && readableSourceIds.has(row.copiedFromId) ? row.copiedFromId : null,
      publishedAt: row.publishedAt,
      updatedAt: row.updatedAt,
      currentVersion: row.currentVersion,
      latestVersion: newestVersions.get(row.id) ?? null,
      lastEditedBy: row.lastEditedByUsername ? { username: row.lastEditedByUsername } : null,
      canEdit: editableIds.includes(row.id),
      usage: pickListedUsage(usages.get(row.id) ?? NO_TEMPLATE_USAGE)
    }));
  }

  /** Earlier versions may hold what the template no longer publishes, such as a removed key, and a version that failed its checks, waits for review or was rejected never was published, so only editors see past the current one. */
  async listVersions(id: string): Promise<ListedTemplateVersion[]> {
    const template = await this.findReadable(id);
    const versions = await this.templateVersionRepository.listByTemplate(id);
    const deploysByVersion = await this.templateUsageEventRepository.countDeploysByVersion(id);
    const isEditor = this.#hasUpdateRule(template);
    const readableVersions = isEditor ? versions : versions.filter(version => version.id === template.currentVersionId);

    return readableVersions.map(version => ({
      ...version,
      ...(!isEditor && NO_EDITOR_ONLY_VERSION_FIELDS),
      deploys: deploysByVersion.get(version.id) ?? 0
    }));
  }

  async getVersion(id: string, version: number): Promise<PublishedTemplateVersion> {
    const template = await this.findReadable(id);
    const found = await this.templateVersionRepository.findByTemplateAndVersion(id, version);
    assert(found, 404, VERSION_NOT_FOUND);
    assert(found.id === template.currentVersionId || this.#hasUpdateRule(template), 404, VERSION_NOT_FOUND);

    return this.#toPublishedVersion(found, template);
  }

  /** Mirrors `getVersion`, so a deployment can only name a version its caller could read. */
  async findDeployableVersion(versionId: string): Promise<{ templateId: string; versionId: string }> {
    const version = await this.templateVersionRepository.findById(versionId);
    assert(version, 404, VERSION_NOT_FOUND);
    const template = await this.#findReadableOrNone(version.templateId);
    assert(template && (template.currentVersionId === version.id || this.#hasUpdateRule(template)), 404, VERSION_NOT_FOUND);

    return { templateId: template.id, versionId: version.id };
  }

  /** Names the template only to a caller who can read it, so a deployment seen more widely than its template does not reveal it. */
  async findSourceOfVersion(versionId: string): Promise<TemplateVersionSource | undefined> {
    const version = await this.templateVersionRepository.findById(versionId);
    if (!version) return undefined;

    const template = await this.#findReadableOrNone(version.templateId);

    return template && { templateId: template.id, title: template.title, version: version.version };
  }

  /** Answers 404 rather than 403 for a template the caller may not read, so its existence does not leak, and 410 for a removed one that was once public. */
  async findReadable(id: string): Promise<MarketplaceTemplateRow> {
    const template = await this.#findReadableOrNone(id);

    if (template) return template;

    const removedTitle = await this.templateRemovalRepository.findRemovedTitle(id);

    throw removedTitle === undefined ? createError(404, "Template not found") : createTemplateRemovedError(removedTitle);
  }

  async #findReadableOrNone(id: string): Promise<MarketplaceTemplateRow | undefined> {
    const ability = this.authService.ability;
    const repository = ability.can("read", "Template") ? this.marketplaceTemplateRepository.accessibleBy(ability, "read") : this.marketplaceTemplateRepository;

    return await repository.findReadable(id);
  }

  get #activeOrganizationId(): string | undefined {
    return this.executionContextService.get("ORGANIZATION_CONTEXT")?.organizationId;
  }

  #toPublishedVersion(version: TemplateVersionOutput, template: MarketplaceTemplateRow): PublishedTemplateVersion {
    return {
      ...version,
      ...(!this.#hasUpdateRule(template) && NO_EDITOR_ONLY_VERSION_FIELDS),
      readme: version.readme ?? (template.description || null),
      resources: version.resources ?? summarizeTemplateHardware(version.sdl) ?? null
    };
  }

  /** Uses the writer's own predicate, so the UI never offers an edit that the write would refuse. */
  #canEditInActiveOrganization(template: MarketplaceTemplateRow | UserTemplateListRow): boolean {
    return !findTemplateWriteRefusal(template, "update", { ability: this.authService.ability, activeOrganizationId: this.#activeOrganizationId });
  }

  #hasUpdateRule(template: MarketplaceTemplateRow): boolean {
    return this.authService.ability.can("update", subject("Template", { ...template }));
  }
}
