import { Alert, Card, CardContent } from "@akashnetwork/ui/components";

import { TransactionInfo } from "./TransactionInfo";

import { Title } from "@/components/Title";
import { TxMessageRow } from "@/components/transactions/TxMessageRow";
import type { TransactionDetail } from "@/types";

/** The transaction page while the explorer is off. */
export function ConsoleApiTransaction({ transaction }: { transaction: TransactionDetail | null }) {
  return (
    <>
      <Title className="mb-4">Transaction Details</Title>

      {transaction ? (
        <>
          <TransactionInfo transaction={transaction} />

          <div className="mt-6">
            <Title subTitle className="mb-4">
              Messages
            </Title>

            {transaction.messages.map(msg => (
              <Card key={msg.id} className="mb-2 p-0">
                <CardContent className="p-0">
                  <TxMessageRow message={msg} />
                </CardContent>
              </Card>
            ))}
          </div>
        </>
      ) : (
        <Alert className="my-4">Transaction not found or indexed yet. Please wait a few seconds before refreshing.</Alert>
      )}
    </>
  );
}
