import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";

import type { StripeTransactionRepository } from "@src/billing/repositories/stripe-transaction/stripe-transaction.repository";
import type { OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import { envSchema } from "@src/template-marketplace/config/env.config";
import type { StoredTemplateCounts, TemplateQuotaRepository } from "@src/template-marketplace/repositories/template-quota/template-quota.repository";
import { TemplateQuotaService } from "./template-quota.service";

const CONFIG = envSchema.parse({
  TEMPLATE_MAX_PER_PAID_ORGANIZATION: "500",
  TEMPLATE_MAX_PER_UNPAID_ORGANIZATION: "20",
  TEMPLATE_VERSION_MAX_PER_PAID_ORGANIZATION: "10000",
  TEMPLATE_VERSION_MAX_PER_UNPAID_ORGANIZATION: "200"
});

describe(TemplateQuotaService.name, () => {
  describe("assertRoomFor", () => {
    it.each([
      { hasPaid: false, stored: { templates: 19, versions: 198 } },
      { hasPaid: true, stored: { templates: 499, versions: 9998 } }
    ])("lets a new template through while the organization has room for it and its first version (paid: $hasPaid)", async ({ hasPaid, stored }) => {
      const { service, organizationId } = setup({ hasPaid, stored });

      await expect(service.assertRoomFor("template", organizationId)).resolves.toBeUndefined();
    });

    it("refuses a template past the unpaid limit and names the limit adding credits lifts it to", async () => {
      const { service, organizationId } = setup({ hasPaid: false, stored: { templates: 20, versions: 20 } });

      await expect(service.assertRoomFor("template", organizationId)).rejects.toMatchObject({
        status: 403,
        errorCode: "template_quota_reached",
        message: "Your organization reached its limit of 20 templates. Delete templates you no longer need, or add credits to raise the limit to 500.",
        data: { counted: "templates", limit: 20, paidLimit: 500 }
      });
    });

    it("refuses a template past the paid limit without offering a higher one", async () => {
      const { service, organizationId } = setup({ hasPaid: true, stored: { templates: 500, versions: 500 } });

      const error = await service.assertRoomFor("template", organizationId).catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        status: 403,
        message: "Your organization reached its limit of 500 templates. Delete templates you no longer need to save new ones.",
        data: { counted: "templates", limit: 500 }
      });
      expect(error).not.toHaveProperty("data.paidLimit");
    });

    it("refuses a template when the organization keeps all the versions it may, since the template brings its first one", async () => {
      const { service, organizationId } = setup({ hasPaid: false, stored: { templates: 3, versions: 200 } });

      await expect(service.assertRoomFor("template", organizationId)).rejects.toMatchObject({
        message:
          "Your organization reached its limit of 200 saved template versions. Delete templates you no longer need, or add credits to raise the limit to 10,000.",
        data: { counted: "versions", limit: 200, paidLimit: 10_000 }
      });
    });

    it("lets a version through on a full count of templates", async () => {
      const { service, organizationId } = setup({ hasPaid: false, stored: { templates: 20, versions: 199 } });

      await expect(service.assertRoomFor("version", organizationId)).resolves.toBeUndefined();
    });

    it("refuses a version past the paid limit", async () => {
      const { service, organizationId } = setup({ hasPaid: true, stored: { templates: 1, versions: 10_000 } });

      await expect(service.assertRoomFor("version", organizationId)).rejects.toMatchObject({
        status: 403,
        data: { counted: "versions", limit: 10_000 }
      });
    });

    it("offers no higher limit when the paid one is not higher", async () => {
      const config = envSchema.parse({ TEMPLATE_MAX_PER_PAID_ORGANIZATION: "20", TEMPLATE_MAX_PER_UNPAID_ORGANIZATION: "20" });
      const { service, organizationId } = setup({ hasPaid: false, stored: { templates: 20, versions: 0 }, config });

      await expect(service.assertRoomFor("template", organizationId)).rejects.toMatchObject({
        message: "Your organization reached its limit of 20 templates. Delete templates you no longer need to save new ones."
      });
    });

    it("locks the organization before reading its payments and counts", async () => {
      const { service, organizationId, steps, organizationRepository } = setup({ hasPaid: true, stored: { templates: 0, versions: 0 } });

      await service.assertRoomFor("template", organizationId);

      expect(steps).toEqual([`lock organization ${organizationId}`, `has paid ${organizationId}`, `count ${organizationId}`]);
      expect(organizationRepository.findOneByAndLock).toHaveBeenCalledWith({ id: organizationId }, { strength: "no key update" });
    });
  });

  function setup(input: { hasPaid: boolean; stored: StoredTemplateCounts; config?: typeof CONFIG }) {
    const organizationId = faker.string.uuid();
    const steps: string[] = [];
    const organizationRepository = mock<OrganizationRepository>();
    organizationRepository.findOneByAndLock.mockImplementation(async query => {
      steps.push(`lock organization ${query?.id}`);
      return undefined;
    });
    const stripeTransactionRepository = mock<StripeTransactionRepository>();
    stripeTransactionRepository.hasSucceededPayment.mockImplementation(async id => {
      steps.push(`has paid ${id}`);
      return input.hasPaid;
    });
    const templateQuotaRepository = mock<TemplateQuotaRepository>();
    templateQuotaRepository.countStored.mockImplementation(async id => {
      steps.push(`count ${id}`);
      return input.stored;
    });
    const service = new TemplateQuotaService(templateQuotaRepository, stripeTransactionRepository, organizationRepository, input.config ?? CONFIG);

    return { service, organizationId, steps, organizationRepository };
  }
});
