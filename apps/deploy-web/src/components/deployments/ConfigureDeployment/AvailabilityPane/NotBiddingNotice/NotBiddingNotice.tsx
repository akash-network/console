import type { FC } from "react";
import { useEffect, useId, useRef } from "react";
import { Button } from "@akashnetwork/ui/components";
import { ArrowRightIcon, MessageSquareIcon, TriangleAlertIcon } from "lucide-react";

import { useServices } from "@src/context/ServicesProvider";
import { describeBiddingAlternative, describeNotBiddingProviders } from "@src/utils/providerUtils";

export const DEPENDENCIES = {
  useServices
};

export type BiddingAlternative = { label: string; biddingProviderCount: number; onSwitch: () => void };

type Props = {
  notBiddingCount: number;
  providerCount: number;
  biddingAlternative?: BiddingAlternative;
  onRequestCompute: () => void;
  dependencies?: typeof DEPENDENCIES;
};

export const NotBiddingNotice: FC<Props> = ({ notBiddingCount, providerCount, biddingAlternative, onRequestCompute, dependencies: d = DEPENDENCIES }) => {
  const titleId = useId();
  const { analyticsService } = d.useServices();
  const bidsUnlikely = notBiddingCount >= providerCount;
  const trackedBidsUnlikelyRef = useRef<boolean | null>(null);

  useEffect(
    function trackWarningShown() {
      if (trackedBidsUnlikelyRef.current === bidsUnlikely) return;
      trackedBidsUnlikelyRef.current = bidsUnlikely;
      analyticsService.track("configure_not_bidding_warning_shown", {
        category: "deployments",
        bidsUnlikely,
        notBiddingProviderCount: notBiddingCount,
        screenedProviderCount: providerCount
      });
    },
    [bidsUnlikely, notBiddingCount, providerCount, analyticsService]
  );

  if (!bidsUnlikely) {
    return (
      <p role="status" className="flex items-start gap-2 rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-muted-foreground">
        <TriangleAlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
        {describeNotBiddingProviders(notBiddingCount, providerCount)}.
      </p>
    );
  }

  return (
    <section aria-labelledby={titleId} className="flex items-start gap-2 rounded-md border border-warning/50 bg-warning/10 px-3 py-2">
      <TriangleAlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      <div className="space-y-2">
        <h3 id={titleId} className="text-sm font-semibold">
          Bids are unlikely
        </h3>
        <p className="text-sm text-muted-foreground">
          {describeNotBiddingProviders(notBiddingCount, providerCount)}.{" "}
          {biddingAlternative && `${describeBiddingAlternative(biddingAlternative.label, biddingAlternative.biddingProviderCount)} `}You can still request bids,
          or tell us what you need.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {biddingAlternative && (
            <Button type="button" size="sm" onClick={biddingAlternative.onSwitch} className="gap-2">
              Switch to {biddingAlternative.label}
              <ArrowRightIcon className="h-4 w-4" aria-hidden="true" />
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" onClick={onRequestCompute} className="gap-2 bg-background">
            <MessageSquareIcon className="h-4 w-4" aria-hidden="true" />
            Request compute
          </Button>
        </div>
      </div>
    </section>
  );
};
