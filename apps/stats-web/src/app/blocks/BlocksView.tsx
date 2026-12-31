"use client";
import { BlocksTable } from "./BlocksTable";
import { ExplorerBlocks } from "./ExplorerBlocks";

import { useFlag } from "@/hooks/useFlag";

export function BlocksView({ before }: { before: number | undefined }) {
  return useFlag("block_explorer") ? <ExplorerBlocks before={before} /> : <BlocksTable />;
}
