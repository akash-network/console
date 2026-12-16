"use client";
import { useId } from "react";
import { cn } from "@akashnetwork/ui/utils";
import { CircleX, Info, TriangleAlert } from "lucide-react";

import type { RepositoryPreview } from "../appBuild/appBuild";

type ReadinessFinding = RepositoryPreview["readiness"][number];

type Props = { findings: ReadinessFinding[] };

const SEVERITY_ORDER: Record<ReadinessFinding["severity"], number> = { error: 0, warning: 1, info: 2 };

const SEVERITY_STYLES = {
  error: { Icon: CircleX, label: "Build will fail", className: "border-destructive/50 bg-destructive/10 text-destructive" },
  warning: { Icon: TriangleAlert, label: "Warning", className: "border-warning/50 bg-warning/10" },
  info: { Icon: Info, label: "Note", className: "bg-muted/40 text-muted-foreground" }
} satisfies Record<ReadinessFinding["severity"], unknown>;

/** Findings never disable Deploy, since Console reads only a few files and the user may know better. */
export function ReadinessFindings({ findings }: Props) {
  const headingId = useId();

  if (findings.length === 0) return null;

  const sorted = [...findings].sort((left, right) => SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity]);
  const hasError = findings.some(({ severity }) => severity === "error");

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-medium">
        Before you deploy
      </h3>
      <ul className="flex flex-col gap-2">
        {sorted.map(({ code, severity, message }) => {
          const { Icon, label, className } = SEVERITY_STYLES[severity];

          return (
            <li
              key={`${code}-${message}`}
              data-severity={severity}
              className={cn("flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[13px]", className)}
            >
              <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", severity === "warning" && "text-warning")} aria-label={label} role="img" />
              <span>{message}</span>
            </li>
          );
        })}
      </ul>
      {hasError && <p className="text-[13px] text-muted-foreground">Console only looked at a few files, so you can still deploy.</p>}
    </section>
  );
}
