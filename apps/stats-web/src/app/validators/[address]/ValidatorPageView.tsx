"use client";
import { ValidatorsInfo } from "./ValidatorInfo";
import { ValidatorView } from "./ValidatorView";

import { Title } from "@/components/Title";
import { useFlag } from "@/hooks/useFlag";
import type { ValidatorDetail } from "@/types";

export function ValidatorPageView({ validator }: { validator: ValidatorDetail }) {
  if (useFlag("block_explorer")) return <ValidatorView operatorAddress={validator.operatorAddress} section="blocks" />;

  return (
    <>
      <Title>Validator Details</Title>

      <div className="mt-6">
        <ValidatorsInfo validator={validator} />
      </div>
    </>
  );
}
