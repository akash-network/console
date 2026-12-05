import { faker } from "@faker-js/faker";
import { afterEach, beforeAll, describe, expect, it, vi } from "bun:test";
import { eq } from "drizzle-orm";
import { container } from "tsyringe";

import { startJobQueues } from "@src/app/providers/jobs.provider";
import { UserAuthTokenService } from "@src/auth/services/user-auth-token/user-auth-token.service";
import { type ApiPgDatabase, POSTGRES_DB, resolveTable } from "@src/core";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { app } from "@src/rest-app";
import { TemplateVersionRepository } from "@src/template-marketplace/repositories/template-version/template-version.repository";
import type { UserOutput } from "@src/user/repositories";
import { UserRepository } from "@src/user/repositories/user/user.repository";
import { UserTemplateRepository } from "@src/user/repositories/user-template/user-template.repository";

import { seedPersonalOrganizationIdOf } from "@test/seeders/db/user-with-wallet.seeder";
import { createOrganizationContext } from "@test/seeders/organization-context.seeder";

describe("User templates", () => {
  beforeAll(async () => {
    await startJobQueues();
  }, 20_000);

  const userRepository = container.resolve(UserRepository);
  const userTemplateRepository = container.resolve(UserTemplateRepository);
  const userAuthTokenService = container.resolve(UserAuthTokenService);
  const templateVersionRepository = container.resolve(TemplateVersionRepository);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("POST /v1/user/saveTemplate", () => {
    it("saves a template whose resource quantities are whole numbers", async () => {
      const { user, token } = await setup();
      const template = buildTemplate({ cpu: 1000, ram: 536870912, storage: 1073741824 });

      const response = await saveTemplate(token, template);

      expect(response.status).toBe(200);
      expect(await userTemplateRepository.findById(await response.text(), user.userId!)).toMatchObject({
        userId: user.userId,
        title: template.title,
        cpu: 1000,
        ram: 536870912,
        storage: 1073741824
      });
    });

    it("saves a public template as public but not listed while template_marketplace is off", async () => {
      const { user, token } = await setup({ isMarketplaceOn: false });

      const response = await saveTemplate(token, { ...buildTemplate(), isPublic: true });

      const templateId = await response.text();
      expect(await findStoredTemplate(templateId)).toMatchObject({ visibility: "public", isListed: false, authorId: user.id });
      expect(await templateVersionRepository.listByTemplate(templateId)).toHaveLength(1);
    });

    it("answers a save exactly as before", async () => {
      const { token } = await setup();

      const response = await saveTemplate(token, buildTemplate());

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/plain");
      expect(await response.text()).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("versions an update that changes the sdl and leaves one that keeps it", async () => {
      const { token } = await setup();
      const template = buildTemplate();
      const id = await (await saveTemplate(token, template)).text();

      await saveTemplate(token, { ...template, id, title: faker.lorem.words(3) });
      expect(await templateVersionRepository.listByTemplate(id)).toHaveLength(1);

      await saveTemplate(token, { ...template, id, sdl: "version: '2.1'" });
      const versions = await templateVersionRepository.listByTemplate(id);

      expect(versions.map(({ version }) => version)).toEqual([2, 1]);
      expect(await templateVersionRepository.findCurrent(id)).toMatchObject({ version: 2, sdl: "version: '2.1'" });
    });

    it("keeps visibility in step with isPublic on an update while template_marketplace is off", async () => {
      const { token } = await setup({ isMarketplaceOn: false });
      const template = buildTemplate();
      const id = await (await saveTemplate(token, template)).text();

      await saveTemplate(token, { ...template, id, isPublic: true });
      expect(await findStoredTemplate(id)).toMatchObject({ visibility: "public", isListed: false });

      await saveTemplate(token, { ...template, id, isPublic: false });
      expect(await findStoredTemplate(id)).toMatchObject({ visibility: "private", isListed: true });
    });

    it("keeps an organization template organization-visible when it is re-saved private", async () => {
      const { token } = await setup();
      const template = buildTemplate();
      const id = await (await saveTemplate(token, template)).text();
      await setStoredState(id, { visibility: "organization", isListed: true });

      await saveTemplate(token, { ...template, id, isPublic: false });

      expect(await findStoredTemplate(id)).toMatchObject({ isPublic: false, visibility: "organization", isListed: true });
    });

    it("keeps a listed public template listed when it is re-saved public", async () => {
      const { token } = await setup();
      const template = { ...buildTemplate(), isPublic: true };
      const id = await (await saveTemplate(token, { ...template, isPublic: false })).text();
      await setStoredState(id, { visibility: "public", isPublic: true, isListed: true });

      await saveTemplate(token, { ...template, id });

      expect(await findStoredTemplate(id)).toMatchObject({ isPublic: true, visibility: "public", isListed: true });
    });

    it("records a version when a template written without one is saved again with the same sdl", async () => {
      const { user, token } = await setup();
      const template = buildTemplate();
      const id = await createTemplateWithoutVersion(user, template);
      expect(await findStoredTemplate(id)).toMatchObject({ currentVersionId: null });

      const response = await saveTemplate(token, { ...template, id });

      const versions = await templateVersionRepository.listByTemplate(id);
      expect(response.status).toBe(200);
      expect(versions.map(({ version }) => version)).toEqual([1]);
      expect(await findStoredTemplate(id)).toMatchObject({ currentVersionId: versions[0].id });
    });

    it("records a version when the template's sdl was changed behind its current version", async () => {
      const { token } = await setup();
      const template = buildTemplate();
      const id = await (await saveTemplate(token, template)).text();
      const driftedSdl = "version: '2.9'";
      await setStoredState(id, { sdl: driftedSdl });

      await saveTemplate(token, { ...template, id, sdl: driftedSdl });

      expect(await templateVersionRepository.findCurrent(id)).toMatchObject({ version: 2, sdl: driftedSdl });
    });

    it("repairs a private template stored as public when it is saved private", async () => {
      const { token } = await setup();
      const template = buildTemplate();
      const id = await (await saveTemplate(token, template)).text();
      await setStoredState(id, { visibility: "public", isListed: false });

      await saveTemplate(token, { ...template, id, isPublic: false });

      expect(await findStoredTemplate(id)).toMatchObject({ isPublic: false, visibility: "private", isListed: true });
    });

    it("answers 409 to a save that would create a public template while template_marketplace is on, and creates it private", async () => {
      const { token } = await setup();
      const template = buildTemplate();

      const refused = await saveTemplate(token, { ...template, isPublic: true });

      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ code: "template_publish_gate_required" });

      const saved = await saveTemplate(token, { ...template, isPublic: false });

      expect(saved.status).toBe(200);
      expect(await findStoredTemplate(await saved.text())).toMatchObject({ visibility: "private", isPublic: false });
    });

    it("answers 409 to a save that would make a private template public while template_marketplace is on, and changes nothing", async () => {
      const { token } = await setup();
      const template = buildTemplate();
      const id = await (await saveTemplate(token, template)).text();

      const response = await saveTemplate(token, { ...template, id, sdl: 'version: "2.1"', isPublic: true });

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "template_publish_gate_required" });
      expect(await findStoredTemplate(id)).toMatchObject({ visibility: "private", isPublic: false, sdl: template.sdl });
      expect(await templateVersionRepository.listByTemplate(id)).toHaveLength(1);
    });

    it("repairs a public template stored as private when it is saved public while template_marketplace is off", async () => {
      const { token } = await setup({ isMarketplaceOn: false });
      const template = { ...buildTemplate(), isPublic: true };
      const id = await (await saveTemplate(token, template)).text();
      await setStoredState(id, { visibility: "private", isListed: true });

      await saveTemplate(token, { ...template, id });

      expect(await findStoredTemplate(id)).toMatchObject({ isPublic: true, visibility: "public", isListed: false });
    });

    it.each([
      { field: "cpu", value: 0.1 },
      { field: "ram", value: -1 },
      { field: "storage", value: Number.MAX_SAFE_INTEGER + 1 }
    ])("answers 400 without saving for a $field of $value", async ({ field, value }) => {
      const { user, token } = await setup();

      const response = await saveTemplate(token, { ...buildTemplate(), [field]: value });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "BadRequestError", code: "validation_error" });
      expect(await userTemplateRepository.findAllByUserId(user.userId!)).toEqual([]);
    });

    it("answers 400 without saving for a title longer than 255 characters", async () => {
      const { user, token } = await setup();

      const response = await saveTemplate(token, buildTemplate({ title: "a".repeat(256) }));

      expect(response.status).toBe(400);
      expect(await userTemplateRepository.findAllByUserId(user.userId!)).toEqual([]);
    });
  });

  function buildTemplate(overrides: Partial<{ title: string; cpu: number; ram: number; storage: number }> = {}) {
    return {
      sdl: "version: '2.0'",
      title: faker.lorem.words(3),
      cpu: 500,
      ram: 268435456,
      storage: 536870912,
      isPublic: false,
      ...overrides
    };
  }

  async function createTemplateWithoutVersion(user: UserOutput, template: ReturnType<typeof buildTemplate>) {
    const organizationId = await seedPersonalOrganizationIdOf(user.id);
    const executionContextService = container.resolve(ExecutionContextService);

    return await executionContextService.runWithContext(async () => {
      executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext({ organizationId, organizationType: "personal" }));

      return await userTemplateRepository.createTemplate(user.userId!, template);
    });
  }

  async function setStoredState(
    id: string,
    state: { sdl?: string; visibility?: "private" | "organization" | "public"; isPublic?: boolean; isListed?: boolean }
  ) {
    const templates = resolveTable("Templates");
    await container.resolve<ApiPgDatabase>(POSTGRES_DB).update(templates).set(state).where(eq(templates.id, id));
  }

  async function findStoredTemplate(id: string) {
    const templates = resolveTable("Templates");
    const [row] = await container.resolve<ApiPgDatabase>(POSTGRES_DB).select().from(templates).where(eq(templates.id, id));

    return row;
  }

  async function saveTemplate(token: string, template: Record<string, unknown>) {
    return await app.request("/v1/user/saveTemplate", {
      method: "POST",
      body: JSON.stringify(template),
      headers: new Headers({ "Content-Type": "application/json", authorization: `Bearer ${token}` })
    });
  }

  async function setup({ isMarketplaceOn = true }: { isMarketplaceOn?: boolean } = {}) {
    const user = await userRepository.create({ userId: faker.string.uuid() });
    const token = faker.string.alphanumeric(40);

    vi.spyOn(container.resolve(FeatureFlagsService), "isEnabled").mockImplementation(flag => isMarketplaceOn || flag !== FeatureFlags.TEMPLATE_MARKETPLACE);

    vi.spyOn(userAuthTokenService, "getValidUserId").mockImplementation(async received => (received.replace(/^Bearer +/i, "") === token ? user.userId! : null));

    return { user, token };
  }
});
