import type { ReactNode } from "react";

import { AccountLink } from "@/components/AccountLink";
import { Link } from "@/components/Link/Link";
import { Panel, PanelTitle } from "@/components/stats/Panel";
import { useNow } from "@/hooks/useNow";
import { formatCoins } from "@/lib/coins/coins";
import { formatAgo, formatDateTime, formatNumber } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { useTokenUnits } from "@/queries";
import type { ExplorerTransactionDetail } from "@/services/explorer-api/explorer-api.service";

export function TransactionFactsPanel({ transaction }: { transaction: ExplorerTransactionDetail }) {
  const { hash, height, datetime, code, fee, feePayer, feeGranter, gasUsed, gasWanted, memo, timeoutHeight, signers } = transaction;
  const now = useNow(1000);
  const units = useTokenUnits();
  const time = new Date(datetime).getTime();
  const lastValidHeight = Number(timeoutHeight);

  return (
    <Panel label="Details" className="flex flex-col gap-4 px-5 py-5 sm:px-6">
      <PanelTitle>Details</PanelTitle>
      <dl className="flex flex-col gap-3 text-[13px]">
        <Fact label="Hash">{hash}</Fact>
        <Fact label="Result">{code === 0 ? "Success" : "Failed"}</Fact>
        <Fact label="Block">
          <Link href={UrlService.block(height)}>{formatNumber(height)}</Link>
        </Fact>
        <Fact label="Time">
          {formatDateTime(time)} <span className="text-faint">({formatAgo(time, now)})</span>
        </Fact>
        <Fact label="Fee">{formatCoins(fee, units) || "None"}</Fact>
        {feePayer && (
          <Fact label="Fee paid by">
            <AccountLink address={feeGranter ?? feePayer} />
            {feeGranter && feeGranter !== feePayer && (
              <span className="text-muted-foreground">
                {" "}
                for <AccountLink address={feePayer} />
              </span>
            )}
          </Fact>
        )}
        <Fact label="Gas used">
          {formatNumber(gasUsed)} <span className="text-faint">of {formatNumber(gasWanted)} asked for</span>
        </Fact>
        {signers.length > 0 && (
          <Fact label={signers.length > 1 ? "Signers" : "Signer"}>
            <ul className="flex flex-col gap-1.5">
              {signers.map((signer, index) => (
                <li key={index}>
                  <Signer signer={signer} />
                </li>
              ))}
            </ul>
          </Fact>
        )}
        {memo && <Fact label="Memo">{memo}</Fact>}
        {lastValidHeight > 0 && Number.isSafeInteger(lastValidHeight) && <Fact label="Valid until block">{formatNumber(lastValidHeight)}</Fact>}
      </dl>
    </Panel>
  );
}

function Signer({ signer: { address, sequence, multisig } }: { signer: ExplorerTransactionDetail["signers"][number] }) {
  return (
    <>
      {address ? <AccountLink address={address} /> : "Unknown account"} <span className="text-faint">(sequence {sequence})</span>
      {multisig && (
        <span className="block text-muted-foreground">
          {multisig.threshold} of these {multisig.members.length} must sign:{" "}
          {multisig.members.map((member, index) => (
            <span key={member}>
              {index > 0 && ", "}
              <AccountLink address={member} />
            </span>
          ))}
        </span>
      )}
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[150px_minmax(0,1fr)] sm:gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-all font-mono text-xs leading-relaxed">{children}</dd>
    </div>
  );
}
