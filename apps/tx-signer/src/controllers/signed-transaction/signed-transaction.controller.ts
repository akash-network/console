import { inject, singleton } from "tsyringe";

import type { FindUnrecordedTransactionsRequestInput, FindUnrecordedTransactionsResponseOutput } from "@src/http-schemas/tx.schema";
import { SignedTransactionService } from "@src/services/signed-transaction/signed-transaction.service";

@singleton()
export class SignedTransactionController {
  constructor(@inject(SignedTransactionService) private readonly signedTransactionService: SignedTransactionService) {}

  async findUnrecorded({ data: { hashes } }: FindUnrecordedTransactionsRequestInput): Promise<FindUnrecordedTransactionsResponseOutput> {
    return { data: { hashes: await this.signedTransactionService.findUnrecorded(hashes) } };
  }
}
