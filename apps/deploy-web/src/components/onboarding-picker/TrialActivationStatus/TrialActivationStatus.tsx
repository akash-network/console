import { Button } from "@akashnetwork/ui/components";
import { LoaderCircle } from "lucide-react";

import { SUPPORT_EMAIL } from "@src/config/ui.config";

type Props = {
  isSlow: boolean;
  hasQueuedDeploy?: boolean;
  hint?: string;
  onCancelQueuedDeploy?: () => void;
};

export function TrialActivationStatus({
  isSlow,
  hasQueuedDeploy,
  hint = "You can already pick what to deploy. It starts on its own as soon as your trial is ready.",
  onCancelQueuedDeploy
}: Props) {
  return (
    <div role="status" className="flex flex-col gap-4 rounded-[14px] border border-border bg-card p-[22px] text-left sm:flex-row sm:items-center">
      <LoaderCircle aria-hidden className="h-6 w-6 shrink-0 animate-spin text-muted-foreground" />
      <div className="flex flex-1 flex-col gap-1.5">
        <h2 className="text-[17px] font-semibold leading-6 tracking-tight text-foreground">Activating your free trial</h2>
        <p className="text-[13.5px] leading-5 text-muted-foreground">
          {isSlow ? "This is taking longer than usual, and we're still trying." : "This usually takes under 30 seconds."}{" "}
          {hasQueuedDeploy ? "Your deployment starts on its own as soon as your trial is ready." : hint}
        </p>
        {isSlow && (
          <p className="text-[13.5px] leading-5 text-muted-foreground">
            Still waiting?{" "}
            <a href={`mailto:${SUPPORT_EMAIL}`} className="font-semibold text-foreground underline">
              Contact support
            </a>
          </p>
        )}
      </div>
      {onCancelQueuedDeploy && (
        <Button type="button" variant="outline" size="sm" onClick={onCancelQueuedDeploy}>
          Choose something else
        </Button>
      )}
    </div>
  );
}
