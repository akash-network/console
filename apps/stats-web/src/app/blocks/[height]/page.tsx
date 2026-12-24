import type { Network } from "@akashnetwork/network-store";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";

import { BlockPageView } from "./BlockPageView";

import { PageContainer } from "@/components/PageContainer";
import { serverEnvConfig } from "@/config/server-env.config";
import { parseBlockHeight } from "@/lib/blockPages/blockPages";
import { createLogger } from "@/lib/createLogger/createLogger";
import { createNetworkSearchParamsSchema } from "@/lib/networkSearchParams/networkSearchParams";
import { notFoundOnMalformedId } from "@/lib/notFoundOnMalformedId/notFoundOnMalformedId";
import { serverFetch } from "@/lib/serverFetch";
import { serverApiUrlService } from "@/services/api-url/server-api-url.service";
import type { BlockDetail } from "@/types";

const logger = createLogger({ context: "BlockDetailPage" });

const BlockDetailPageSchema = z.object({
  params: z.object({
    height: z.string()
  }),
  searchParams: createNetworkSearchParamsSchema(serverEnvConfig.NEXT_PUBLIC_DEFAULT_NETWORK_ID)
});
type ParsedBlockDetailProps = z.infer<typeof BlockDetailPageSchema>;
type BlockDetailPageProps = {
  params: Promise<ParsedBlockDetailProps["params"]>;
  searchParams: Promise<ParsedBlockDetailProps["searchParams"]>;
};

export async function generateMetadata({ params }: BlockDetailPageProps): Promise<Metadata> {
  const { height } = await params;
  return {
    title: `Block #${height}`
  };
}

async function fetchBlockData(height: number, network: Network["id"]): Promise<BlockDetail | null> {
  const apiUrl = serverApiUrlService.getBaseApiUrlFor(network);
  const response = await serverFetch(`${apiUrl}/v1/blocks/${height}`);

  notFoundOnMalformedId(response);

  if (!response.ok && response.status !== 404) {
    logger.error({ event: "BLOCK_FETCH_ERROR", height, network, status: response.status });
    throw new Error(`Error fetching block data: ${height}`);
  } else if (response.status === 404) {
    logger.debug({ event: "BLOCK_NOT_FOUND", height, network });
    return null;
  }

  return response.json();
}

export default async function BlockDetailPage(props: BlockDetailPageProps) {
  const [params, searchParams] = await Promise.all([props.params, props.searchParams]);
  const {
    params: { height },
    searchParams: { network }
  } = BlockDetailPageSchema.parse({ params, searchParams });
  const blockHeight = parseBlockHeight(height);

  if (blockHeight === undefined) notFound();

  const block = await fetchBlockData(blockHeight, network);

  return (
    <PageContainer>
      <BlockPageView height={blockHeight} block={block} />
    </PageContainer>
  );
}
