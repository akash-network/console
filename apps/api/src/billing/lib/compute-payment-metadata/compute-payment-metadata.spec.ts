import { faker } from "@faker-js/faker";
import { describe, expect, it } from "vitest";

import { computePaymentMetadataOf } from "./compute-payment-metadata";

describe(computePaymentMetadataOf.name, () => {
  it("names the transaction, the product, the buyer and the organization", () => {
    const transaction = { id: faker.string.uuid(), userId: faker.string.uuid(), organizationId: faker.string.uuid() };

    expect(computePaymentMetadataOf(transaction)).toEqual({
      internal_transaction_id: transaction.id,
      product: "compute",
      user_id: transaction.userId,
      organization_id: transaction.organizationId
    });
  });

  it("leaves out the buyer of a payment no person made", () => {
    const transaction = { id: faker.string.uuid(), userId: null, organizationId: faker.string.uuid() };

    expect(computePaymentMetadataOf(transaction)).toEqual({
      internal_transaction_id: transaction.id,
      product: "compute",
      organization_id: transaction.organizationId
    });
  });
});
