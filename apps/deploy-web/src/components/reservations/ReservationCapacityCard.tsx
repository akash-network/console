"use client";
import type { FC } from "react";
import { useId } from "react";
import { Badge } from "@akashnetwork/ui/components";
import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { UrlService } from "@src/utils/urlUtils";
import type { ReservedProvider } from "./reservationDeployPreview";
import { capacityByModel } from "./reservationDeployPreview";

type Props = { reservationId: string; providers: ReservedProvider[]; onRequestCapacity: () => void };

export const ReservationCapacityCard: FC<Props> = ({ reservationId, providers, onRequestCapacity }) => {
  const titleId = useId();
  const capacity = capacityByModel(providers);

  return (
    <section
      aria-labelledby={titleId}
      className="flex min-h-[262px] flex-1 flex-col gap-4 rounded-[14px] border border-neutral-950 bg-[#0C0C0E] p-5 text-neutral-50 shadow-sm dark:border-zinc-800 dark:bg-[#121214]"
    >
      <div className="flex flex-col gap-1.5">
        <h3 id={titleId} className="text-[17px] font-bold leading-[22px] tracking-[-0.015em]">
          Request more capacity
        </h3>
        <p className="text-[13px] leading-[19px] text-neutral-50/65">
          Need more GPUs, another model or a longer term? Offers you accept join your reservation.
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-neutral-50/65">Free now</span>
          <Badge variant="outline" className="border-neutral-50/30 text-neutral-50/80">
            Preview data
          </Badge>
        </div>
        <ul className="flex flex-col gap-2">
          {capacity.map(model => (
            <li key={model.gpuModel} className="flex justify-between text-[13.5px]">
              <span>{model.gpuModel}</span>
              <span className="font-mono">
                {model.free} of {model.reserved}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className="mt-auto flex items-center gap-4">
        <button
          type="button"
          onClick={onRequestCapacity}
          className="inline-flex h-[30px] items-center gap-1.5 rounded-lg bg-neutral-50 px-3 text-[13px] font-medium text-neutral-950"
        >
          Request capacity
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <Link href={UrlService.reservation(reservationId)} className="text-[13px] text-neutral-50/65 underline hover:text-neutral-50">
          View reservation
        </Link>
      </div>
    </section>
  );
};
