import Stripe from "stripe";
import { inject, singleton } from "tsyringe";

import { STRIPE_CLIENT } from "@src/billing/providers/stripe-client.provider";
import { CustomerService } from "@src/billing/services/customer/customer.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core";

const MAX_STRIPE_PAGE_SIZE = 100;

export interface CustomerEmailBackfillResult {
  filled: number;
  unresolved: number;
}

/** Fills in only the customers Stripe holds no email for, so an address someone set in the Dashboard is never overwritten. */
@singleton()
export class CustomerEmailBackfillService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    @inject(STRIPE_CLIENT) private readonly stripe: Stripe,
    private readonly customerService: CustomerService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: CustomerEmailBackfillService.name });
  }

  async run({ dryRun }: { dryRun: boolean }): Promise<CustomerEmailBackfillResult> {
    const result: CustomerEmailBackfillResult = { filled: 0, unresolved: 0 };
    let page: Stripe.ApiList<Stripe.Customer> | undefined;

    do {
      page = await this.stripe.customers.list({ limit: MAX_STRIPE_PAGE_SIZE, starting_after: page?.data.at(-1)?.id });

      for (const customer of page.data.filter(({ email }) => !email)) {
        const outcome = await this.#fillEmail(customer.id, dryRun);
        result[outcome] += 1;
      }
    } while (page.has_more);

    this.#logger.info({ event: "STRIPE_CUSTOMER_EMAIL_BACKFILL", ...result, dryRun });

    return result;
  }

  async #fillEmail(customerId: string, dryRun: boolean): Promise<keyof CustomerEmailBackfillResult> {
    const email = await this.customerService.findEmailOfCustomer(customerId);

    if (!email) {
      this.#logger.info({ event: "STRIPE_CUSTOMER_EMAIL_UNRESOLVED", customerId });
      return "unresolved";
    }

    if (dryRun) return "filled";

    return (await this.#setEmailUnlessRefused(customerId, email)) ? "filled" : "unresolved";
  }

  /** Stripe refuses an address it finds malformed on every run, so one of them must not stop the customers listed after it. */
  async #setEmailUnlessRefused(customerId: string, email: string): Promise<boolean> {
    try {
      await this.customerService.setEmail(customerId, email);
      return true;
    } catch (error) {
      if (!(error instanceof Stripe.errors.StripeInvalidRequestError)) throw error;

      this.#logger.warn({ event: "STRIPE_CUSTOMER_EMAIL_REFUSED", customerId, code: error.code });
      return false;
    }
  }
}
