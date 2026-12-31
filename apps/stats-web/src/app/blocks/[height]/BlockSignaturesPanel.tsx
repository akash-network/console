import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { ValidatorName } from "@/components/ValidatorName";
import { formatNumber } from "@/lib/statsFormat/statsFormat";
import { useBlockSignatures } from "@/queries";
import type { BlockSignatureList, BlockSigner } from "@/services/explorer-api/explorer-api.service";

export function BlockSignaturesPanel({ height }: { height: number }) {
  const { data, isError, refetch } = useBlockSignatures(height);

  return (
    <Panel label="Signatures" className="flex flex-col gap-4 px-5 py-5 sm:px-6">
      <PanelTitle>Signatures</PanelTitle>
      {!data && isError && <LoadError subject="the signatures" onRetry={() => refetch()} />}
      {!data && !isError && <div aria-busy aria-label="Loading the signatures" className="h-40 animate-pulse rounded bg-nested" />}
      {data?.status === "pending" && (
        <p className="text-sm text-muted-foreground">This is the newest block. Its signatures arrive with the next one, in a few seconds.</p>
      )}
      {data?.status === "not_kept" && (
        <p className="text-sm text-muted-foreground">This block is too old to show who signed it. Signatures are kept for recent blocks only.</p>
      )}
      {data?.status === "recorded" && <RecordedSignatures signatures={data} />}
    </Panel>
  );
}

function RecordedSignatures({ signatures: { signed, votedNil, missed, unidentifiedMissedCount } }: { signatures: BlockSignatureList }) {
  const missedCount = missed.length + unidentifiedMissedCount;
  const validatorCount = signed.length + votedNil.length + missedCount;

  return (
    <>
      <p className="text-sm text-muted-foreground">
        <span className="font-medium text-foreground">
          {formatNumber(signed.length)} of {formatNumber(validatorCount)}
        </span>{" "}
        validators signed this block.
      </p>
      <SignerList title="Missed" count={missedCount} signers={missed} dotClassName="bg-akash" />
      <SignerList title="Signed for no block" count={votedNil.length} signers={votedNil} dotClassName="bg-amber-500" />
      <SignerList title="Signed" count={signed.length} signers={signed} dotClassName="bg-emerald-500" />
    </>
  );
}

function SignerList({ title, count, signers, dotClassName }: { title: string; count: number; signers: BlockSigner[]; dotClassName: string }) {
  if (count === 0) return null;

  return (
    <section className="flex flex-col gap-2.5">
      <h3 className="flex items-center gap-2 text-[13px] font-medium">
        <span className={`h-2 w-2 rounded-full ${dotClassName}`} aria-hidden />
        {title} <span className="font-mono text-xs font-normal text-faint">{formatNumber(count)}</span>
      </h3>
      <ul aria-label={title} className="grid gap-x-5 gap-y-2 text-[13px] sm:grid-cols-2 lg:grid-cols-4">
        {signers.map(signer => (
          <li key={signer.hexAddress} className="min-w-0">
            <ValidatorName validator={signer} />
          </li>
        ))}
        {count > signers.length && <li className="text-muted-foreground">{formatNumber(count - signers.length)} not identified</li>}
      </ul>
    </section>
  );
}
