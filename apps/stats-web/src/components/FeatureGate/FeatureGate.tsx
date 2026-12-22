"use client";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";

import { useFlag } from "@/hooks/useFlag";
import type { FeatureFlag } from "@/types/feature-flags";

export function FeatureGate({ flag, children }: { flag: FeatureFlag; children: ReactNode }) {
  const isEnabled = useFlag(flag);

  if (!isEnabled) notFound();

  return <>{children}</>;
}
