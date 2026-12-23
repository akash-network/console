import type { FC } from "react";
import { cn } from "@akashnetwork/ui/utils";

import type { TemplateFit } from "./reservationDeployPreview";

const DOT_CLASSES: Record<TemplateFit["tone"], string> = {
  fits: "bg-green-600",
  substitute: "bg-amber-500",
  short: "bg-muted-foreground",
  unknown: "bg-muted-foreground"
};

export const TemplateFitBadge: FC<{ fit: TemplateFit }> = ({ fit }) => (
  <span className="mt-2 inline-flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
    <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", DOT_CLASSES[fit.tone])} aria-hidden="true" />
    {fit.label}
    <span className="font-mono text-[11px] uppercase tracking-[0.08em]">· Preview data</span>
  </span>
);
