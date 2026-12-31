"use client";
import { ExplorerValidators } from "./ExplorerValidators";
import { ValidatorsTable } from "./ValidatorsTable";

import { Title } from "@/components/Title";
import { useFlag } from "@/hooks/useFlag";

export function ValidatorsView() {
  if (useFlag("block_explorer")) return <ExplorerValidators />;

  return (
    <>
      <Title className="mb-4">Validators</Title>
      <ValidatorsTable />
    </>
  );
}
