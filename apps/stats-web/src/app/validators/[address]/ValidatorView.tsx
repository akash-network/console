"use client";
import { Avatar, AvatarFallback, AvatarImage } from "@akashnetwork/ui/components";
import { User } from "lucide-react";

import { ValidatorBlocksPanel } from "./ValidatorBlocksPanel";
import { ValidatorComparison } from "./ValidatorComparison";
import { ValidatorDelegatorsPanel } from "./ValidatorDelegatorsPanel";
import { ValidatorFactsPanel } from "./ValidatorFactsPanel";
import { ValidatorFlowsPanel } from "./ValidatorFlowsPanel";
import { ValidatorPowerPanel } from "./ValidatorPowerPanel";
import { ValidatorSigningPanel } from "./ValidatorSigningPanel";
import { ValidatorStakeChangesPanel } from "./ValidatorStakeChangesPanel";
import { ValidatorVotesPanel } from "./ValidatorVotesPanel";

import { Link } from "@/components/Link/Link";
import { SectionNav } from "@/components/SectionNav";
import { LoadError } from "@/components/stats/Panel";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { validatorStatusText } from "@/lib/validatorStatus/validatorStatus";
import { useValidator } from "@/queries";

export type ValidatorSection = "blocks" | "votes" | "stake";

export function ValidatorView({ operatorAddress, section }: { operatorAddress: string; section: ValidatorSection }) {
  const { data: validator, isError, refetch } = useValidator(operatorAddress);

  return (
    <div className="flex flex-col gap-5 pt-7">
      <Link href={UrlService.validators()} className="w-fit text-xs font-medium text-muted-foreground hover:text-akash hover:no-underline">
        ← All validators
      </Link>

      {validator === undefined && isError && <LoadError subject="this validator" onRetry={() => refetch()} />}
      {validator === undefined && !isError && <LoadingValidator />}
      {validator === null && <p className="py-20 text-center text-sm text-muted-foreground">There is no validator with this address.</p>}

      {validator && (
        <>
          <header className="flex items-center gap-4">
            <Avatar className="h-14 w-14">
              <AvatarImage src={validator.avatarUrl ?? undefined} alt="" />
              <AvatarFallback>
                <User aria-hidden />
              </AvatarFallback>
            </Avatar>
            <div className="flex min-w-0 flex-col gap-2">
              <h1 className="truncate text-2xl font-semibold leading-tight tracking-[-0.025em] sm:text-[28px]">{validator.moniker ?? operatorAddress}</h1>
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span
                  className={cn(
                    "h-1.5 w-1.5 flex-none rounded-full",
                    validator.status === "bonded" ? "bg-emerald-500" : validator.jailed ? "bg-akash" : "bg-faint"
                  )}
                  aria-hidden
                />
                {validatorStatusText(validator)}
              </span>
            </div>
          </header>

          <ValidatorComparison validator={validator} />

          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
            <div className="flex min-w-0 flex-col gap-4">
              <SectionNav
                label="Validator"
                current={section}
                sections={[
                  { section: "blocks", label: "Blocks", href: UrlService.validator(operatorAddress) },
                  { section: "votes", label: "Votes", href: UrlService.validatorVotes(operatorAddress) },
                  { section: "stake", label: "Stake", href: UrlService.validatorStake(operatorAddress) }
                ]}
              />
              {section === "votes" && <ValidatorVotesPanel operatorAddress={operatorAddress} />}
              {section === "stake" && (
                <>
                  <ValidatorPowerPanel operatorAddress={operatorAddress} />
                  <ValidatorFlowsPanel operatorAddress={operatorAddress} />
                  <ValidatorStakeChangesPanel operatorAddress={operatorAddress} />
                  <ValidatorDelegatorsPanel validator={validator} />
                </>
              )}
              {section === "blocks" && (
                <>
                  <ValidatorSigningPanel validator={validator} />
                  <ValidatorBlocksPanel operatorAddress={operatorAddress} />
                </>
              )}
            </div>
            <ValidatorFactsPanel validator={validator} />
          </div>
        </>
      )}
    </div>
  );
}

function LoadingValidator() {
  return (
    <div aria-label="Loading the validator" aria-busy className="flex flex-col gap-4">
      <div className="h-14 w-1/2 animate-pulse rounded bg-nested" />
      <div className="h-24 animate-pulse rounded-lg bg-nested" />
      <div className="h-80 animate-pulse rounded-lg bg-nested" />
    </div>
  );
}
