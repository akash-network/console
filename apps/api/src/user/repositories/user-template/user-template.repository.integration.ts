import { createMongoAbility, ForbiddenError, type MongoAbility } from "@casl/ability";
import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { container } from "tsyringe";

import { type ApiPgDatabase, POSTGRES_DB, resolveTable } from "@src/core";
import { TxService } from "@src/core/services";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { TemplateVersionRepository } from "@src/template-marketplace/repositories/template-version/template-version.repository";
import { UserRepository } from "@src/user/repositories/user/user.repository";
import { type TemplateInput, UserTemplateRepository } from "./user-template.repository";

import { seedOrganization, seedProject } from "@test/seeders/db/organization.seeder";
import { seedTemplatePublisher } from "@test/seeders/db/template.seeder";
import { seedPersonalOrganizationIdOf } from "@test/seeders/db/user-with-wallet.seeder";
import { createOrganizationContext } from "@test/seeders/organization-context.seeder";

describe(UserTemplateRepository.name, () => {
  const createdUserIds: string[] = [];
  const createdTemplateIds: string[] = [];

  afterEach(async () => {
    const { userTemplateRepository } = setup();
    const userRepository = container.resolve(UserRepository);

    if (createdTemplateIds.length > 0) {
      await userTemplateRepository.deleteById(createdTemplateIds);
    }
    if (createdUserIds.length > 0) {
      await userRepository.deleteById(createdUserIds);
    }

    createdTemplateIds.length = 0;
    createdUserIds.length = 0;
  });

  describe("findById", () => {
    it("returns template with user setting when found", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId! });

      const result = await userTemplateRepository.findById(template.id, user.userId!);

      expect(result).toMatchObject({
        id: template.id,
        userId: user.userId,
        title: template.title,
        description: template.description,
        cpu: template.cpu,
        ram: template.ram,
        storage: template.storage,
        sdl: template.sdl,
        username: user.username,
        isPublic: template.isPublic
      });
    });

    it("returns undefined when template not found", async () => {
      const { userTemplateRepository } = setup();

      const result = await userTemplateRepository.findById(faker.string.uuid());

      expect(result).toBeUndefined();
    });
  });

  describe("isFavorite", () => {
    it("returns true when template is favorited by user", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId! });
      await createTestFavorite({ userId: user.userId!, templateId: template.id });

      const result = await userTemplateRepository.isFavorite(template.id, user.userId!);

      expect(result).toBe(true);
    });

    it("returns false when template is not favorited by user", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId! });

      const result = await userTemplateRepository.isFavorite(template.id, user.userId!);

      expect(result).toBe(false);
    });

    it("returns false when template is favorited by different user", async () => {
      const { userTemplateRepository } = setup();
      const user1 = await createTestUser();
      const user2 = await createTestUser();
      const template = await createTestTemplate({ userId: user1.userId! });
      await createTestFavorite({ userId: user1.userId!, templateId: template.id });

      const result = await userTemplateRepository.isFavorite(template.id, user2.userId!);

      expect(result).toBe(false);
    });
  });

  describe("countFavorites", () => {
    it("counts the users who favorited the template and nobody else's favorites", async () => {
      const { userTemplateRepository } = setup();
      const [author, fan, otherFan] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
      const template = await createTestTemplate({ userId: author.userId! });
      const otherTemplate = await createTestTemplate({ userId: author.userId! });
      await recordFavorite({ userId: author.userId!, templateId: template.id });
      await recordFavorite({ userId: fan.userId!, templateId: template.id });
      await recordFavorite({ userId: otherFan.userId!, templateId: template.id });
      await recordFavorite({ userId: fan.userId!, templateId: otherTemplate.id });

      expect(await userTemplateRepository.countFavorites(template.id)).toBe(3);
      expect(await userTemplateRepository.countFavorites(otherTemplate.id)).toBe(1);
    });

    it("counts none for a template nobody favorited", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const template = await createTestTemplate({ userId: author.userId! });

      expect(await userTemplateRepository.countFavorites(template.id)).toBe(0);
    });

    it("has an index that leads with the template to seek the count by", async () => {
      const indexes = await container.resolve<ApiPgDatabase>(POSTGRES_DB).execute<{
        indexdef: string;
      }>(sql`select indexdef from pg_indexes where tablename = 'templateFavorite' and indexname = 'templateFavorite_templateId_userId_idx'`);

      expect([...indexes]).toEqual([
        { indexdef: 'CREATE INDEX "templateFavorite_templateId_userId_idx" ON public."templateFavorite" USING btree ("templateId", "userId")' }
      ]);
    });
  });

  describe("deleteById", () => {
    it("deletes template by id and userId", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId! });

      await userTemplateRepository.deleteById(template.id, user.userId!);

      const deleted = await findStoredTemplate(template.id);
      expect(deleted).toBeUndefined();
    });

    it("refuses to delete a template outside the rules attached and keeps it", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const { organization, defaultProject, otherProject } = await seedOrganizationWithProjects();
      const template = await createTestTemplate({ userId: user.userId! }, organization.id);
      const ability = abilityOnProjects(organization.id, { read: [defaultProject.id], manage: [otherProject.id] });

      const deleted = runInOrganization(organization.id, () => userTemplateRepository.accessibleBy(ability, "delete").deleteById(template.id, user.userId!));

      await expect(deleted).rejects.toBeInstanceOf(ForbiddenError);
      expect(await findStoredTemplate(template.id)).toMatchObject({ id: template.id });
    });

    it("does not delete template if userId does not match", async () => {
      const { userTemplateRepository } = setup();
      const user1 = await createTestUser();
      const user2 = await createTestUser();
      const template = await createTestTemplate({ userId: user1.userId! });

      await userTemplateRepository.deleteById(template.id, user2.userId!);

      const stillExists = await findStoredTemplate(template.id);
      expect(stillExists).toBeDefined();
    });
  });

  describe("removeFavorite", () => {
    it("answers whether a favorite was removed", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId! });
      await createTestFavorite({ userId: user.userId!, templateId: template.id });

      const removed = [
        await userTemplateRepository.removeFavorite(user.userId!, template.id),
        await userTemplateRepository.removeFavorite(user.userId!, template.id)
      ];

      expect(removed).toEqual([true, false]);
    });

    it("removes favorite for user and template", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId! });
      await createTestFavorite({ userId: user.userId!, templateId: template.id });

      await userTemplateRepository.removeFavorite(user.userId!, template.id);

      const isFavorite = await userTemplateRepository.isFavorite(template.id, user.userId!);
      expect(isFavorite).toBe(false);
    });

    it("does nothing when favorite does not exist", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId! });

      await expect(userTemplateRepository.removeFavorite(user.userId!, template.id)).resolves.not.toThrow();
    });
  });

  describe("addFavorite", () => {
    it("answers whether the favorite was added", async () => {
      const { userTemplateRepository } = setup();
      const [author, reader] = [await createTestUser(), await createTestUser()];
      const [publicTemplate, privateTemplate] = [
        await createTestTemplate({ userId: author.userId!, isPublic: true }),
        await createTestTemplate({ userId: author.userId! })
      ];

      const added = [
        await userTemplateRepository.addFavorite(reader.userId!, publicTemplate.id),
        await userTemplateRepository.addFavorite(reader.userId!, publicTemplate.id),
        await userTemplateRepository.addFavorite(reader.userId!, privateTemplate.id)
      ];

      expect(added).toEqual([true, false, false]);
    });

    it("records no favorite on a private template of another user", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const reader = await createTestUser();
      const template = await createTestTemplate({ userId: author.userId! });

      await userTemplateRepository.addFavorite(reader.userId!, template.id);

      expect(await userTemplateRepository.isFavorite(template.id, reader.userId!)).toBe(false);
    });

    it("records a favorite on a public template of another user", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const reader = await createTestUser();
      const template = await createTestTemplate({ userId: author.userId!, isPublic: true });

      await userTemplateRepository.addFavorite(reader.userId!, template.id);

      expect(await userTemplateRepository.isFavorite(template.id, reader.userId!)).toBe(true);
    });

    it("adds favorite for user and template", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId! });

      await userTemplateRepository.addFavorite(user.userId!, template.id);

      const isFavorite = await userTemplateRepository.isFavorite(template.id, user.userId!);
      expect(isFavorite).toBe(true);
    });

    it("does nothing when favorite already exists", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId! });
      await createTestFavorite({ userId: user.userId!, templateId: template.id });

      await expect(userTemplateRepository.addFavorite(user.userId!, template.id)).resolves.not.toThrow();

      const isFavorite = await userTemplateRepository.isFavorite(template.id, user.userId!);
      expect(isFavorite).toBe(true);
    });
  });

  describe("findById for a reader", () => {
    it("returns a public template to anyone, signed in or not", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const reader = await createTestUser();
      const template = await createTestTemplate({ userId: author.userId!, isPublic: true });

      expect(await userTemplateRepository.findById(template.id, reader.userId!)).toMatchObject({ id: template.id });
      expect(await userTemplateRepository.findById(template.id, "")).toMatchObject({ id: template.id });
    });

    it("returns a private template to its author", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const template = await createTestTemplate({ userId: author.userId! });

      expect(await userTemplateRepository.findById(template.id, author.userId!)).toMatchObject({ id: template.id, username: author.username });
    });

    it("keeps a private template from another user and from anonymous visitors", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const reader = await createTestUser();
      const template = await createTestTemplate({ userId: author.userId! });

      expect(await userTemplateRepository.findById(template.id, reader.userId!)).toBeUndefined();
      expect(await userTemplateRepository.findById(template.id, "")).toBeUndefined();
    });

    it("returns a private template to its author only inside the active organization, in organization mode", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const [active, other] = await Promise.all([seedOrganization(), seedOrganization()]);
      const activeTemplate = await createTestTemplate({ userId: author.userId! }, active.id);
      const otherTemplate = await createTestTemplate({ userId: author.userId! }, other.id);

      const [readable, hidden] = await runInOrganization(active.id, () =>
        Promise.all([userTemplateRepository.findById(activeTemplate.id, author.userId!), userTemplateRepository.findById(otherTemplate.id, author.userId!)])
      );

      expect(readable).toMatchObject({ id: activeTemplate.id });
      expect(hidden).toBeUndefined();
    });

    it("returns a public template whatever the rules attached and a private one only within them", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const { organization, otherProject } = await seedOrganizationWithProjects();
      const [publicTemplate, privateTemplate, readableTemplate] = await Promise.all([
        createTestTemplate({ userId: author.userId!, isPublic: true }, organization.id),
        createTestTemplate({ userId: author.userId! }, organization.id),
        createTestTemplate({ userId: author.userId! }, organization.id)
      ]);
      await moveTemplate(readableTemplate.id, otherProject.id);
      const repository = userTemplateRepository.accessibleBy(abilityOnProjects(organization.id, { read: [otherProject.id], manage: [] }), "read");

      const found = await runInOrganization(organization.id, () =>
        Promise.all([publicTemplate, privateTemplate, readableTemplate].map(({ id }) => repository.findById(id, author.userId!)))
      );

      expect(found.map(template => template?.id)).toEqual([publicTemplate.id, undefined, readableTemplate.id]);
    });

    it("keeps a private template from another member of the same organization, in organization mode", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const colleague = await createTestUser();
      const organization = await seedOrganization();
      const template = await createTestTemplate({ userId: author.userId! }, organization.id);

      const result = await runInOrganization(organization.id, () => userTemplateRepository.findById(template.id, colleague.userId!));

      expect(result).toBeUndefined();
    });

    it("returns a public team template whose author deleted their account without naming an author", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const team = await seedOrganization();
      const template = await createTestTemplate({ userId: author.userId!, isPublic: true }, team.id);
      await userTemplateRepository.detachFromTeams(author.userId!);

      expect(await userTemplateRepository.findById(template.id, "")).toMatchObject({ id: template.id, userId: null, username: "" });
    });
  });

  describe("detachFromTeams", () => {
    it("names no author on the templates the user saved for team organizations and leaves the others as they are", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const colleague = await createTestUser();
      const [team, personal] = await Promise.all([seedOrganization(), seedOrganization({ type: "personal" })]);
      const teamTemplate = await createTestTemplate({ userId: author.userId! }, team.id);
      const personalTemplate = await createTestTemplate({ userId: author.userId! }, personal.id);
      const colleagueTemplate = await createTestTemplate({ userId: colleague.userId! }, team.id);

      await userTemplateRepository.detachFromTeams(author.userId!);

      expect(await findStoredTemplate(teamTemplate.id)).toMatchObject({ userId: null, organizationId: team.id, title: teamTemplate.title });
      expect(await findStoredTemplate(personalTemplate.id)).toMatchObject({ userId: author.userId, organizationId: personal.id });
      expect(await findStoredTemplate(colleagueTemplate.id)).toMatchObject({ userId: colleague.userId, organizationId: team.id });
    });
  });

  describe("getFavoriteTemplates", () => {
    it("keeps listing a favorite public team template whose author deleted their account", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const reader = await createTestUser();
      const team = await seedOrganization();
      const template = await createTestTemplate({ userId: author.userId!, isPublic: true }, team.id);
      await recordFavorite({ userId: reader.userId!, templateId: template.id });
      await userTemplateRepository.detachFromTeams(author.userId!);

      const results = await userTemplateRepository.getFavoriteTemplates(reader.userId!);

      expect(results).toEqual([expect.objectContaining({ id: template.id, userId: null, username: "" })]);
    });

    it("leaves out another user's private template marked as favorite", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const reader = await createTestUser();
      const privateTemplate = await createTestTemplate({ userId: author.userId! });
      const publicTemplate = await createTestTemplate({ userId: author.userId!, isPublic: true });
      await recordFavorite({ userId: reader.userId!, templateId: privateTemplate.id });
      await recordFavorite({ userId: reader.userId!, templateId: publicTemplate.id });

      const results = await userTemplateRepository.getFavoriteTemplates(reader.userId!);

      expect(results.map(t => t.id)).toEqual([publicTemplate.id]);
    });

    it("returns all favorite templates for user", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template1 = await createTestTemplate({ userId: user.userId! });
      const template2 = await createTestTemplate({ userId: user.userId! });
      await createTestFavorite({ userId: user.userId!, templateId: template1.id });
      await createTestFavorite({ userId: user.userId!, templateId: template2.id });

      const results = await userTemplateRepository.getFavoriteTemplates(user.userId!);

      expect(results).toHaveLength(2);
      expect(results.map(t => t.id)).toEqual(expect.arrayContaining([template1.id, template2.id]));
    });

    it("returns empty array when user has no favorites", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();

      const results = await userTemplateRepository.getFavoriteTemplates(user.userId!);

      expect(results).toEqual([]);
    });

    it("returns only favorites for specified user", async () => {
      const { userTemplateRepository } = setup();
      const user1 = await createTestUser();
      const user2 = await createTestUser();
      const template1 = await createTestTemplate({ userId: user1.userId! });
      const template2 = await createTestTemplate({ userId: user2.userId! });
      await createTestFavorite({ userId: user1.userId!, templateId: template1.id });
      await createTestFavorite({ userId: user2.userId!, templateId: template2.id });

      const results = await userTemplateRepository.getFavoriteTemplates(user1.userId!);

      expect(results).toHaveLength(1);
      expect(results[0].id).toBe(template1.id);
    });
  });

  describe("createTemplate", () => {
    it("creates new template when id is not provided", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const templateData = {
        sdl: faker.lorem.paragraph(),
        title: faker.lorem.words(3),
        cpu: faker.number.int({ min: 1000, max: 10000 }),
        ram: faker.number.int({ min: 1000000, max: 10000000 }),
        storage: faker.number.int({ min: 1000000, max: 100000000 }),
        isPublic: true,
        description: faker.lorem.sentence()
      };

      const templateId = await runInOrganization(await personalOrganizationIdOfAuthor(user.userId!), () =>
        userTemplateRepository.createTemplate(user.userId!, templateData)
      );
      createdTemplateIds.push(templateId);

      const template = await findStoredTemplate(templateId);
      expect(template).toBeDefined();
      expect(template?.title).toBe(templateData.title);
      expect(template?.sdl).toBe(templateData.sdl);
      expect(template?.isPublic).toBe(true);
    });

    it("attributes the template to its author and files a public one as public but not listed", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();

      const templateId = await runInOrganization(await personalOrganizationIdOfAuthor(user.userId!), () =>
        userTemplateRepository.createTemplate(user.userId!, { ...buildTemplateInput(), isPublic: true }, { authorId: user.id })
      );
      createdTemplateIds.push(templateId);

      expect(await findStoredTemplate(templateId)).toMatchObject({ authorId: user.id, visibility: "public", isListed: false });
    });

    it("files a template saved without isPublic as private and listed", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();

      const templateId = await runInOrganization(await personalOrganizationIdOfAuthor(user.userId!), () =>
        userTemplateRepository.createTemplate(user.userId!, buildTemplateInput())
      );
      createdTemplateIds.push(templateId);

      expect(await findStoredTemplate(templateId)).toMatchObject({ visibility: "private", isListed: true });
    });

    it("leaves the author empty when none is named", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();

      const templateId = await runInOrganization(await personalOrganizationIdOfAuthor(user.userId!), () =>
        userTemplateRepository.createTemplate(user.userId!, buildTemplateInput())
      );
      createdTemplateIds.push(templateId);

      expect(await findStoredTemplate(templateId)).toMatchObject({ authorId: null });
    });

    it("records the template a copy was made from", async () => {
      const { userTemplateRepository } = setup();
      const user1 = await createTestUser();
      const user2 = await createTestUser();
      const originalTemplate = await createTestTemplate({ userId: user1.userId! });
      const templateData = {
        sdl: faker.lorem.paragraph(),
        title: faker.lorem.words(3),
        cpu: faker.number.int({ min: 1000, max: 10000 }),
        ram: faker.number.int({ min: 1000000, max: 10000000 }),
        storage: faker.number.int({ min: 1000000, max: 100000000 })
      };

      const newTemplateId = await runInOrganization(await personalOrganizationIdOfAuthor(user2.userId!), () =>
        userTemplateRepository.createTemplate(user2.userId!, templateData, { copiedFromId: originalTemplate.id })
      );
      createdTemplateIds.push(newTemplateId);

      expect(newTemplateId).not.toBe(originalTemplate.id);
      const newTemplate = await findStoredTemplate(newTemplateId);
      expect(newTemplate).toMatchObject({ userId: user2.userId, copiedFromId: originalTemplate.id });
    });

    it("creates the copy under a new id when the submitted template still carries the original's id", async () => {
      const { userTemplateRepository } = setup();
      const owner = await createTestUser();
      const copier = await createTestUser();
      const originalTemplate = await createTestTemplate({ userId: owner.userId! });
      const submittedTemplate = {
        id: originalTemplate.id,
        sdl: faker.lorem.paragraph(),
        title: faker.lorem.words(3),
        cpu: faker.number.int({ min: 1000, max: 10000 }),
        ram: faker.number.int({ min: 1000000, max: 10000000 }),
        storage: faker.number.int({ min: 1000000, max: 100000000 })
      };

      const copyId = await runInOrganization(await personalOrganizationIdOfAuthor(copier.userId!), () =>
        userTemplateRepository.createTemplate(copier.userId!, submittedTemplate, { copiedFromId: submittedTemplate.id })
      );
      createdTemplateIds.push(copyId);

      expect(copyId).not.toBe(originalTemplate.id);
      expect(await findStoredTemplate(copyId)).toMatchObject({ userId: copier.userId, title: submittedTemplate.title });
      expect(await findStoredTemplate(originalTemplate.id)).toMatchObject({ userId: owner.userId, title: originalTemplate.title });
    });

    it("files the template into the project named, or into the organization's default project when none is", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const { organization, defaultProject, otherProject } = await seedOrganizationWithProjects();

      const [inDefault, inNamed] = await runInOrganization(organization.id, () =>
        Promise.all([
          userTemplateRepository.createTemplate(user.userId!, buildTemplateInput()),
          userTemplateRepository.createTemplate(user.userId!, buildTemplateInput(), { projectId: otherProject.id })
        ])
      );
      createdTemplateIds.push(inDefault, inNamed);

      expect(await findStoredTemplate(inDefault)).toMatchObject({ organizationId: organization.id, projectId: defaultProject.id, copiedFromId: null });
      expect(await findStoredTemplate(inNamed)).toMatchObject({ organizationId: organization.id, projectId: otherProject.id });
    });

    it("refuses a template filed outside the rules attached and stores nothing", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const { organization, defaultProject, otherProject } = await seedOrganizationWithProjects();
      const ability = abilityOnProjects(organization.id, { read: [defaultProject.id, otherProject.id], manage: [otherProject.id] });
      const data = buildTemplateInput();

      const created = runInOrganization(organization.id, () => userTemplateRepository.accessibleBy(ability, "create").createTemplate(user.userId!, data));

      await expect(created).rejects.toBeInstanceOf(ForbiddenError);
      expect(await findStoredTemplatesTitled(data.title)).toEqual([]);
    });
  });

  describe("isAuthoredBy", () => {
    it("tells whether the user authored the template inside the active organization, whatever the rules attached", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const colleague = await createTestUser();
      const { organization, otherProject } = await seedOrganizationWithProjects();
      const other = await seedOrganization();
      const template = await createTestTemplate({ userId: author.userId! }, organization.id);
      const elsewhere = await createTestTemplate({ userId: author.userId! }, other.id);
      const repository = userTemplateRepository.accessibleBy(abilityOnProjects(organization.id, { read: [otherProject.id], manage: [] }), "read");

      const answers = await runInOrganization(organization.id, () =>
        Promise.all([
          repository.isAuthoredBy(template.id, author.userId!),
          repository.isAuthoredBy(template.id, colleague.userId!),
          repository.isAuthoredBy(elsewhere.id, author.userId!)
        ])
      );

      expect(answers).toEqual([true, false, false]);
    });
  });

  describe("findVersionState", () => {
    it("returns the stored visibility and no current version for a template without versions", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId!, isPublic: true, description: "# Description" });

      expect(await userTemplateRepository.findVersionState(template.id, user.userId!)).toEqual({
        organizationId: template.organizationId,
        isPublic: true,
        visibility: "public",
        isOfficial: false,
        publishedAt: null,
        summary: null,
        description: "# Description",
        currentVersionId: null,
        currentVersionSdl: null
      });
    });

    it("tells when the template went through the publish gate", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId!, isPublic: true });
      const publishedAt = new Date("2026-11-10T08:00:00.000Z");
      const templates = resolveTable("Templates");
      await container.resolve<ApiPgDatabase>(POSTGRES_DB).update(templates).set({ publishedAt }).where(eq(templates.id, template.id));

      expect(await userTemplateRepository.findVersionState(template.id, user.userId!)).toMatchObject({ publishedAt });
    });

    it("returns the summary the publish checks hold to its limit", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId! });
      const templates = resolveTable("Templates");
      await container.resolve<ApiPgDatabase>(POSTGRES_DB).update(templates).set({ summary: "A short summary" }).where(eq(templates.id, template.id));

      expect(await userTemplateRepository.findVersionState(template.id, user.userId!)).toMatchObject({ summary: "A short summary" });
    });

    it("returns the sdl of the current version rather than the one stored on the template", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId! });
      const version = await container.resolve(TemplateVersionRepository).appendVersion({ templateId: template.id, sdl: "version: '2.1'" });

      expect(await userTemplateRepository.findVersionState(template.id, user.userId!)).toMatchObject({
        currentVersionId: version.id,
        currentVersionSdl: "version: '2.1'"
      });
    });

    it("returns the readme and asked values of the current version", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId! });
      const askedValues = [{ key: "API_KEY", label: "API key", type: "secret" as const, required: true, bindings: [{ service: "web", env: "API_KEY" }] }];
      await container.resolve(TemplateVersionRepository).appendVersion({ templateId: template.id, sdl: "version: '2.1'", readme: "# Readme", askedValues });

      expect(await userTemplateRepository.findVersionState(template.id, user.userId!)).toMatchObject({
        currentVersionReadme: "# Readme",
        currentVersionAskedValues: askedValues
      });
    });

    it("reads the current version a concurrent save committed while it waited for the lock", async () => {
      const { userTemplateRepository } = setup();
      const txService = container.resolve(TxService);
      const versionRepository = container.resolve(TemplateVersionRepository);
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId! });
      const committedSdl = "version: '2.4'";
      const lockHeld = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();

      const holder = txService.transaction(async () => {
        await userTemplateRepository.findVersionState(template.id, user.userId!);
        lockHeld.resolve();
        await release.promise;
        await versionRepository.appendVersion({ templateId: template.id, sdl: committedSdl });
      });
      await lockHeld.promise;
      const waiter = txService.transaction(() => userTemplateRepository.findVersionState(template.id, user.userId!));
      await new Promise(resolve => setTimeout(resolve, 300));
      release.resolve();
      await holder;

      expect(await waiter).toMatchObject({ currentVersionSdl: committedSdl });
    });

    it("returns nothing for a template another user wrote", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const other = await createTestUser();
      const template = await createTestTemplate({ userId: author.userId! });

      expect(await userTemplateRepository.findVersionState(template.id, other.userId!)).toBeUndefined();
    });
  });

  describe("updateTemplate", () => {
    it("updates template fields", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId! });
      const newTitle = faker.lorem.words(3);
      const newDescription = faker.lorem.sentence();

      await userTemplateRepository.updateTemplate(template.id, user.userId!, {
        title: newTitle,
        description: newDescription
      });

      const updatedTemplate = await findStoredTemplate(template.id);
      expect(updatedTemplate?.title).toBe(newTitle);
      expect(updatedTemplate?.description).toBe(newDescription);
    });

    it("moves visibility and listing with isPublic", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId!, isPublic: false });

      await userTemplateRepository.updateTemplate(template.id, user.userId!, { isPublic: true });
      expect(await findStoredTemplate(template.id)).toMatchObject({ isPublic: true, visibility: "public", isListed: false });

      await userTemplateRepository.updateTemplate(template.id, user.userId!, { isPublic: false });
      expect(await findStoredTemplate(template.id)).toMatchObject({ isPublic: false, visibility: "private", isListed: true });
    });

    it("leaves visibility and listing alone when isPublic is not changed", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId!, isPublic: true });
      await setStoredVisibility(template.id, "organization");

      await userTemplateRepository.updateTemplate(template.id, user.userId!, { title: faker.lorem.words(3) });

      expect(await findStoredTemplate(template.id)).toMatchObject({ visibility: "organization", isListed: false });
    });

    it("refreshes updatedAt", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const template = await createTestTemplate({ userId: user.userId! });

      await userTemplateRepository.updateTemplate(template.id, user.userId!, { title: faker.lorem.words(3) });

      const updated = await findStoredTemplate(template.id);
      expect(updated!.updatedAt.getTime()).toBeGreaterThan(template.updatedAt.getTime());
    });

    it("refuses a change outside the rules attached and leaves the template unchanged", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const { organization, defaultProject, otherProject } = await seedOrganizationWithProjects();
      const template = await createTestTemplate({ userId: user.userId! }, organization.id);
      const ability = abilityOnProjects(organization.id, { read: [defaultProject.id], manage: [otherProject.id] });

      const updated = runInOrganization(organization.id, () =>
        userTemplateRepository.accessibleBy(ability, "update").updateTemplate(template.id, user.userId!, { title: faker.lorem.words(4) })
      );

      await expect(updated).rejects.toBeInstanceOf(ForbiddenError);
      expect(await findStoredTemplate(template.id)).toMatchObject({ title: template.title });
    });

    it("changes a template within the rules attached", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const { organization, defaultProject } = await seedOrganizationWithProjects();
      const template = await createTestTemplate({ userId: user.userId! }, organization.id);
      const ability = abilityOnProjects(organization.id, { read: [], manage: [defaultProject.id] });
      const isPublic = !template.isPublic;

      await runInOrganization(organization.id, () =>
        userTemplateRepository.accessibleBy(ability, "update").updateTemplate(template.id, user.userId!, { isPublic })
      );

      expect(await findStoredTemplate(template.id)).toMatchObject({ isPublic });
    });

    it("does not update template if userId does not match", async () => {
      const { userTemplateRepository } = setup();
      const user1 = await createTestUser();
      const user2 = await createTestUser();
      const template = await createTestTemplate({ userId: user1.userId! });

      await userTemplateRepository.updateTemplate(template.id, user2.userId!, {
        title: faker.lorem.words(3)
      });

      const unchangedTemplate = await findStoredTemplate(template.id);
      expect(unchangedTemplate?.title).toBe(template.title);
    });
  });

  describe("findAllByUsername", () => {
    it("returns all public templates for user by username", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const publicTemplate1 = await createTestTemplate({ userId: user.userId!, isPublic: true });
      const publicTemplate2 = await createTestTemplate({ userId: user.userId!, isPublic: true });
      await createTestTemplate({ userId: user.userId!, isPublic: false });

      const results = await userTemplateRepository.findAllByUsername(user.username!);

      expect(results).toHaveLength(2);
      expect(results.map(t => t.id)).toEqual(expect.arrayContaining([publicTemplate1.id, publicTemplate2.id]));
      results.forEach(result => {
        expect(result.username).toBe(user.username);
      });
    });

    it("returns empty array when user has no public templates", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      await createTestTemplate({ userId: user.userId!, isPublic: false });

      const results = await userTemplateRepository.findAllByUsername(user.username!);

      expect(results).toEqual([]);
    });

    it("returns empty array when username does not exist", async () => {
      const { userTemplateRepository } = setup();

      const results = await userTemplateRepository.findAllByUsername("nonexistentuser");

      expect(results).toEqual([]);
    });
  });

  describe("findAllByUserId", () => {
    it("returns all templates for user including private ones", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const publicTemplate = await createTestTemplate({ userId: user.userId!, isPublic: true });
      const privateTemplate = await createTestTemplate({ userId: user.userId!, isPublic: false });

      const results = await userTemplateRepository.findAllByUserId(user.userId!);

      expect(results).toHaveLength(2);
      expect(results.map(t => t.id)).toEqual(expect.arrayContaining([publicTemplate.id, privateTemplate.id]));
    });

    it("lists only the templates within the read rules attached", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const { organization, otherProject } = await seedOrganizationWithProjects();
      await createTestTemplate({ userId: user.userId! }, organization.id);
      const inOther = await createTestTemplate({ userId: user.userId! }, organization.id);
      await moveTemplate(inOther.id, otherProject.id);
      const repository = userTemplateRepository.accessibleBy(abilityOnProjects(organization.id, { read: [otherProject.id], manage: [] }), "read");

      const results = await runInOrganization(organization.id, () => repository.findAllByUserId(user.userId!));

      expect(results.map(({ id }) => id)).toEqual([inOther.id]);
    });

    it("returns empty array when user has no templates", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();

      const results = await userTemplateRepository.findAllByUserId(user.userId!);

      expect(results).toEqual([]);
    });

    it("returns only templates for specified user", async () => {
      const { userTemplateRepository } = setup();
      const user1 = await createTestUser();
      const user2 = await createTestUser();
      const template1 = await createTestTemplate({ userId: user1.userId! });
      await createTestTemplate({ userId: user2.userId! });

      const results = await userTemplateRepository.findAllByUserId(user1.userId!);

      expect(results).toHaveLength(1);
      expect(results[0].id).toBe(template1.id);
    });
  });

  describe("moderated templates", () => {
    it("keeps a hidden public template from everyone but its author", async () => {
      const { userTemplateRepository } = setup();
      const [author, reader] = [await createTestUser(), await createTestUser()];
      const template = await createTestTemplate({ userId: author.userId!, isPublic: true });
      await updateStoredTemplate(template.id, { moderationStatus: "hidden" });

      expect(await userTemplateRepository.findById(template.id, reader.userId!)).toBeUndefined();
      expect(await userTemplateRepository.findById(template.id, "")).toBeUndefined();
      expect(await userTemplateRepository.findById(template.id, author.userId!)).toMatchObject({ id: template.id });
    });

    it("keeps the public templates of a suspended publisher from everyone but their author", async () => {
      const { userTemplateRepository } = setup();
      const [author, reader] = [await createTestUser(), await createTestUser()];
      const template = await createTestTemplate({ userId: author.userId!, isPublic: true });
      await seedTemplatePublisher({ organizationId: template.organizationId, publishingSuspendedAt: new Date(), publishingSuspendedReason: "Spam" });

      expect(await userTemplateRepository.findById(template.id, reader.userId!)).toBeUndefined();
      expect(await userTemplateRepository.findById(template.id, "")).toBeUndefined();
      expect(await userTemplateRepository.findById(template.id, author.userId!)).toMatchObject({ id: template.id });
    });

    it("returns the public templates of a publisher in good standing", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const template = await createTestTemplate({ userId: author.userId!, isPublic: true });
      await seedTemplatePublisher({ organizationId: template.organizationId });

      expect(await userTemplateRepository.findById(template.id, "")).toMatchObject({ id: template.id, username: author.username });
    });

    it("returns a removed template to nobody, its author included", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const template = await createTestTemplate({ userId: author.userId!, isPublic: true });
      await updateStoredTemplate(template.id, { moderationStatus: "removed" });

      expect(await userTemplateRepository.findById(template.id, author.userId!)).toBeUndefined();
      expect(await userTemplateRepository.findById(template.id, "")).toBeUndefined();
    });

    it("lists by username only the public templates that are neither hidden, removed nor of a suspended publisher", async () => {
      const { userTemplateRepository } = setup();
      const [author, suspended] = [await createTestUser(), await createTestUser()];
      const [shown, hidden, removed, ofSuspended] = [
        await createTestTemplate({ userId: author.userId!, isPublic: true }),
        await createTestTemplate({ userId: author.userId!, isPublic: true }),
        await createTestTemplate({ userId: author.userId!, isPublic: true }),
        await createTestTemplate({ userId: suspended.userId!, isPublic: true })
      ];
      await updateStoredTemplate(hidden.id, { moderationStatus: "hidden" });
      await updateStoredTemplate(removed.id, { moderationStatus: "removed" });
      await seedTemplatePublisher({ organizationId: ofSuspended.organizationId, publishingSuspendedAt: new Date() });

      expect((await userTemplateRepository.findAllByUsername(author.username!)).map(template => template.id)).toEqual([shown.id]);
      expect(await userTemplateRepository.findAllByUsername(suspended.username!)).toEqual([]);
    });

    it("lists an author's own templates without the removed ones and with the hidden ones", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const [kept, hidden, removed] = [
        await createTestTemplate({ userId: author.userId! }),
        await createTestTemplate({ userId: author.userId!, isPublic: true }),
        await createTestTemplate({ userId: author.userId!, isPublic: true })
      ];
      await updateStoredTemplate(hidden.id, { moderationStatus: "hidden" });
      await updateStoredTemplate(removed.id, { moderationStatus: "removed" });

      const listed = await userTemplateRepository.findAllByUserId(author.userId!);

      expect(listed.map(template => template.id).sort()).toEqual([kept.id, hidden.id].sort());
    });

    it("drops a favorite from the list once its template is hidden or removed, and records none on one", async () => {
      const { userTemplateRepository } = setup();
      const [author, fan] = [await createTestUser(), await createTestUser()];
      const [shown, hidden, removed] = [
        await createTestTemplate({ userId: author.userId!, isPublic: true }),
        await createTestTemplate({ userId: author.userId!, isPublic: true }),
        await createTestTemplate({ userId: author.userId!, isPublic: true })
      ];
      for (const template of [shown, hidden, removed]) await recordFavorite({ userId: fan.userId!, templateId: template.id });
      await updateStoredTemplate(hidden.id, { moderationStatus: "hidden" });
      await updateStoredTemplate(removed.id, { moderationStatus: "removed" });
      await userTemplateRepository.removeFavorite(fan.userId!, hidden.id);

      expect((await userTemplateRepository.getFavoriteTemplates(fan.userId!)).map(template => template.id)).toEqual([shown.id]);
      expect(await userTemplateRepository.addFavorite(fan.userId!, hidden.id)).toBe(false);
    });

    it("lets no legacy write reach a removed template", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const template = await createTestTemplate({ userId: author.userId!, isPublic: true });
      const organizationId = template.organizationId;
      await updateStoredTemplate(template.id, { moderationStatus: "removed", publishedAt: new Date() });
      const removed = await findStoredTemplate(template.id);

      const [isAuthored, state, isMarked] = await runInOrganization(organizationId, async () => {
        await userTemplateRepository.updateTemplate(template.id, author.userId!, { title: "Renamed" });
        await userTemplateRepository.deleteById(template.id, author.userId!);

        return [
          await userTemplateRepository.isAuthoredBy(template.id, author.userId!),
          await container.resolve(TxService).transaction(() => userTemplateRepository.findVersionState(template.id, author.userId!)),
          await userTemplateRepository.markRemovedIfEverPublic(template.id, author.userId!)
        ];
      });

      expect(isAuthored).toBe(false);
      expect(state).toBeUndefined();
      expect(isMarked).toBe(false);
      expect(await findStoredTemplate(template.id)).toEqual(removed);
    });
  });

  describe("markRemovedIfEverPublic", () => {
    it("marks a template that went through the publish gate removed and says so", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const template = await createTestTemplate({ userId: author.userId!, isPublic: true });
      await updateStoredTemplate(template.id, { publishedAt: new Date() });

      const isMarked = await runInOrganization(template.organizationId, () => userTemplateRepository.markRemovedIfEverPublic(template.id, author.userId!));

      expect(isMarked).toBe(true);
      expect(await findStoredTemplate(template.id)).toMatchObject({ id: template.id, moderationStatus: "removed" });
    });

    it("leaves a template that never went through the publish gate for its caller to delete", async () => {
      const { userTemplateRepository } = setup();
      const author = await createTestUser();
      const template = await createTestTemplate({ userId: author.userId!, isPublic: true });

      const isMarked = await runInOrganization(template.organizationId, () => userTemplateRepository.markRemovedIfEverPublic(template.id, author.userId!));

      expect(isMarked).toBe(false);
      expect(await findStoredTemplate(template.id)).toEqual(template);
    });

    it("marks nothing on a once-public template another user wrote", async () => {
      const { userTemplateRepository } = setup();
      const [author, other] = [await createTestUser(), await createTestUser()];
      const template = await createTestTemplate({ userId: author.userId!, isPublic: true });
      await updateStoredTemplate(template.id, { publishedAt: new Date() });

      const isMarked = await runInOrganization(template.organizationId, () => userTemplateRepository.markRemovedIfEverPublic(template.id, other.userId!));

      expect(isMarked).toBe(false);
      expect(await findStoredTemplate(template.id)).toMatchObject({ moderationStatus: "active" });
    });

    it("refuses to mark a template outside the rules attached and keeps it active", async () => {
      const { userTemplateRepository } = setup();
      const user = await createTestUser();
      const { organization, defaultProject, otherProject } = await seedOrganizationWithProjects();
      const template = await createTestTemplate({ userId: user.userId!, isPublic: true }, organization.id);
      await updateStoredTemplate(template.id, { publishedAt: new Date() });
      const ability = abilityOnProjects(organization.id, { read: [defaultProject.id], manage: [otherProject.id] });

      const marked = runInOrganization(organization.id, () =>
        userTemplateRepository.accessibleBy(ability, "delete").markRemovedIfEverPublic(template.id, user.userId!)
      );

      await expect(marked).rejects.toBeInstanceOf(ForbiddenError);
      expect(await findStoredTemplate(template.id)).toMatchObject({ moderationStatus: "active" });
    });
  });

  describe("deleteAllOwnedBy", () => {
    it("deletes the user's templates and favorites and answers what it deleted, leaving other users' alone", async () => {
      const { userTemplateRepository } = setup();
      const [user, other] = [await createTestUser(), await createTestUser()];
      const publishedAt = new Date("2026-11-01T10:00:00.000Z");
      const [published, neverPublic, ofOther] = [
        await createTestTemplate({ userId: user.userId!, isPublic: true, title: "Llama 3.1 Chat" }),
        await createTestTemplate({ userId: user.userId!, title: "Private notes" }),
        await createTestTemplate({ userId: other.userId!, isPublic: true })
      ];
      await updateStoredTemplate(published.id, { publishedAt });
      await recordFavorite({ userId: user.userId!, templateId: ofOther.id });

      const deleted = await userTemplateRepository.deleteAllOwnedBy(user.userId!);

      expect([...deleted].sort((a, b) => a.title.localeCompare(b.title))).toEqual([
        { id: published.id, title: "Llama 3.1 Chat", publishedAt, removedAt: null },
        { id: neverPublic.id, title: "Private notes", publishedAt: null, removedAt: null }
      ]);
      expect(await findStoredTemplate(published.id)).toBeUndefined();
      expect(await findStoredTemplate(neverPublic.id)).toBeUndefined();
      expect(await findStoredTemplate(ofOther.id)).toBeDefined();
      expect(await userTemplateRepository.isFavorite(ofOther.id, user.userId!)).toBe(false);
    });
  });

  async function updateStoredTemplate(id: string, patch: { moderationStatus?: "active" | "hidden" | "removed"; publishedAt?: Date }) {
    const templates = resolveTable("Templates");
    await container.resolve<ApiPgDatabase>(POSTGRES_DB).update(templates).set(patch).where(eq(templates.id, id));
  }

  async function createTestUser(overrides: { userId?: string; username?: string; email?: string; emailVerified?: boolean } = {}) {
    const userRepository = container.resolve(UserRepository);
    const user = await userRepository.create({
      id: faker.string.uuid(),
      userId: faker.string.uuid(),
      username: `testuser_${Date.now()}_${faker.string.alphanumeric(6)}`,
      email: faker.internet.email(),
      emailVerified: faker.datatype.boolean(),
      subscribedToNewsletter: false,
      ...overrides
    });
    createdUserIds.push(user.id);
    return user;
  }

  async function createTestTemplate(overrides: { userId: string } & Partial<TemplateInput>, organizationId?: string) {
    const { userId, ...data } = overrides;
    const { userTemplateRepository } = setup();
    const create = () =>
      userTemplateRepository.createTemplate(userId, {
        sdl: faker.lorem.paragraph(),
        title: faker.lorem.words(3),
        description: faker.lorem.sentence(),
        cpu: faker.number.int({ min: 1000, max: 10000 }),
        ram: faker.number.int({ min: 1000000, max: 10000000 }),
        storage: faker.number.int({ min: 1000000, max: 100000000 }),
        isPublic: false,
        ...data
      });
    const id = await runInOrganization(organizationId ?? (await personalOrganizationIdOfAuthor(userId)), create);
    const template = await findStoredTemplate(id);
    createdTemplateIds.push(id);
    return template!;
  }

  function buildTemplateInput(): TemplateInput {
    return { sdl: faker.lorem.paragraph(), title: faker.lorem.words(3), cpu: 1000, ram: 1000000, storage: 1000000 };
  }

  async function seedOrganizationWithProjects() {
    const organization = await seedOrganization();
    const [defaultProject, otherProject] = await Promise.all([
      seedProject({ organizationId: organization.id, isDefault: true }),
      seedProject({ organizationId: organization.id })
    ]);

    return { organization, defaultProject, otherProject };
  }

  function abilityOnProjects(organizationId: string, projects: { read: string[]; manage: string[] }) {
    return createMongoAbility<MongoAbility>([
      { action: "read", subject: "Template", conditions: { organizationId, projectId: { $in: projects.read } } },
      { action: "manage", subject: "Template", conditions: { organizationId, projectId: { $in: projects.manage } } }
    ]);
  }

  async function moveTemplate(id: string, projectId: string) {
    const templates = resolveTable("Templates");

    await container.resolve<ApiPgDatabase>(POSTGRES_DB).update(templates).set({ projectId }).where(eq(templates.id, id));
  }

  async function findStoredTemplatesTitled(title: string) {
    const templates = resolveTable("Templates");

    return await container.resolve<ApiPgDatabase>(POSTGRES_DB).select().from(templates).where(eq(templates.title, title));
  }

  async function setStoredVisibility(id: string, visibility: "private" | "organization" | "public") {
    const templates = resolveTable("Templates");
    await container.resolve<ApiPgDatabase>(POSTGRES_DB).update(templates).set({ visibility }).where(eq(templates.id, id));
  }

  async function findStoredTemplate(id: string) {
    const templates = resolveTable("Templates");

    return await container.resolve<ApiPgDatabase>(POSTGRES_DB).query.Templates.findFirst({ where: eq(templates.id, id) });
  }

  async function recordFavorite({ userId, templateId }: { userId: string; templateId: string }) {
    await container
      .resolve<ApiPgDatabase>(POSTGRES_DB)
      .insert(resolveTable("TemplateFavorites"))
      .values({ id: faker.string.uuid(), userId, templateId, addedDate: new Date() });
  }

  async function personalOrganizationIdOfAuthor(externalUserId: string) {
    const author = await container.resolve(UserRepository).findByUserId(externalUserId);
    if (!author) throw new Error(`Seed author ${externalUserId} before their templates`);

    return await seedPersonalOrganizationIdOf(author.id);
  }

  async function runInOrganization<R>(organizationId: string, run: () => Promise<R>) {
    const executionContextService = container.resolve(ExecutionContextService);

    return await executionContextService.runWithContext(async () => {
      executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext({ organizationId }));
      return await run();
    });
  }

  async function createTestFavorite(params: { userId: string; templateId: string }) {
    const { userTemplateRepository } = setup();
    await userTemplateRepository.addFavorite(params.userId, params.templateId);
  }

  function setup() {
    const userTemplateRepository = container.resolve(UserTemplateRepository);
    return { userTemplateRepository };
  }
});
