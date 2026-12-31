import { singleton } from "tsyringe";

import { StripeTransactionRepository } from "@src/billing/repositories/stripe-transaction/stripe-transaction.repository";
import { OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import { createTemplateQuotaError, type TemplateQuotaRefusal } from "@src/template-marketplace/lib/template-quota/template-quota-error";
import { InjectTemplateMarketplaceConfig, type TemplateMarketplaceConfig } from "@src/template-marketplace/providers/config.provider";
import { type StoredTemplateCounts, TemplateQuotaRepository } from "@src/template-marketplace/repositories/template-quota/template-quota.repository";

export type StoredTemplateAddition = "template" | "version";

type Quota = StoredTemplateCounts;

@singleton()
export class TemplateQuotaService {
  constructor(
    private readonly templateQuotaRepository: TemplateQuotaRepository,
    private readonly stripeTransactionRepository: StripeTransactionRepository,
    private readonly organizationRepository: OrganizationRepository,
    @InjectTemplateMarketplaceConfig() private readonly config: TemplateMarketplaceConfig
  ) {}

  /** Call it inside the transaction that saves; it locks the organization row so parallel saves cannot all fit under one count. */
  async assertRoomFor(addition: StoredTemplateAddition, organizationId: string): Promise<void> {
    await this.organizationRepository.findOneByAndLock({ id: organizationId }, { strength: "no key update" });
    const hasPaid = await this.stripeTransactionRepository.hasSucceededPayment(organizationId);
    const quota = hasPaid ? this.#paidQuota : this.#unpaidQuota;
    const stored = await this.templateQuotaRepository.countStored(organizationId);
    const refusal = this.#findRefusal(addition, stored, quota, hasPaid);

    if (refusal) throw createTemplateQuotaError(refusal);
  }

  /** A new template brings its first version, so it needs room for both. */
  #findRefusal(addition: StoredTemplateAddition, stored: StoredTemplateCounts, quota: Quota, hasPaid: boolean): TemplateQuotaRefusal | undefined {
    if (addition === "template" && stored.templates >= quota.templates) {
      return { counted: "templates", limit: quota.templates, paidLimit: this.#raisedLimit(hasPaid, quota.templates, this.#paidQuota.templates) };
    }
    if (stored.versions >= quota.versions) {
      return { counted: "versions", limit: quota.versions, paidLimit: this.#raisedLimit(hasPaid, quota.versions, this.#paidQuota.versions) };
    }

    return undefined;
  }

  #raisedLimit(hasPaid: boolean, limit: number, paidLimit: number): number | undefined {
    return !hasPaid && paidLimit > limit ? paidLimit : undefined;
  }

  get #paidQuota(): Quota {
    return { templates: this.config.TEMPLATE_MAX_PER_PAID_ORGANIZATION, versions: this.config.TEMPLATE_VERSION_MAX_PER_PAID_ORGANIZATION };
  }

  get #unpaidQuota(): Quota {
    return { templates: this.config.TEMPLATE_MAX_PER_UNPAID_ORGANIZATION, versions: this.config.TEMPLATE_VERSION_MAX_PER_UNPAID_ORGANIZATION };
  }
}
