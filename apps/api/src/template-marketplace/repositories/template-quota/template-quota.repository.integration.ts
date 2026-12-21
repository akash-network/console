import { describe, expect, it } from "bun:test";
import { container } from "tsyringe";

import { TemplateQuotaRepository } from "./template-quota.repository";

import { seedOrganization } from "@test/seeders/db/organization.seeder";
import { seedTemplate, seedTemplateVersion } from "@test/seeders/db/template.seeder";

describe(TemplateQuotaRepository.name, () => {
  describe("countStored", () => {
    it("counts the organization's templates of every visibility and moderation status but removed, and their versions", async () => {
      const { repository, organization } = await setup();
      const [privateTemplate, publicTemplate, hiddenTemplate] = await Promise.all([
        seedTemplate({ organizationId: organization.id, visibility: "private" }),
        seedTemplate({ organizationId: organization.id, visibility: "public" }),
        seedTemplate({ organizationId: organization.id, moderationStatus: "hidden" })
      ]);
      await seedVersions(privateTemplate.id, 3);
      await seedVersions(publicTemplate.id, 2);
      await seedVersions(hiddenTemplate.id, 1);

      expect(await repository.countStored(organization.id)).toEqual({ templates: 3, versions: 6 });
    });

    it("leaves out removed templates and their emptied versions", async () => {
      const { repository, organization } = await setup();
      const [kept, removed] = await Promise.all([
        seedTemplate({ organizationId: organization.id }),
        seedTemplate({ organizationId: organization.id, moderationStatus: "removed", removedAt: new Date(), removedBy: "owner" })
      ]);
      await seedVersions(kept.id, 1);
      await seedVersions(removed.id, 4);

      expect(await repository.countStored(organization.id)).toEqual({ templates: 1, versions: 1 });
    });

    it("leaves out the templates and versions of another organization", async () => {
      const { repository, organization } = await setup();
      const otherTemplate = await seedTemplate({ organizationId: (await seedOrganization()).id });
      await seedVersions(otherTemplate.id, 2);

      expect(await repository.countStored(organization.id)).toEqual({ templates: 0, versions: 0 });
    });
  });

  async function seedVersions(templateId: string, count: number) {
    for (let version = 1; version <= count; version++) {
      await seedTemplateVersion({ templateId, version, isCurrent: version === count });
    }
  }

  async function setup() {
    const organization = await seedOrganization();

    return { repository: container.resolve(TemplateQuotaRepository), organization };
  }
});
