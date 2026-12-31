"use client";
import { ConsoleApiBlock } from "./ConsoleApiBlock";
import { ExplorerBlockView } from "./ExplorerBlockView";

import { useFlag } from "@/hooks/useFlag";
import type { BlockDetail } from "@/types";

export function BlockPageView({ height, block }: { height: number; block: BlockDetail | null }) {
  return useFlag("block_explorer") ? <ExplorerBlockView height={height} /> : <ConsoleApiBlock height={height} block={block} />;
}
