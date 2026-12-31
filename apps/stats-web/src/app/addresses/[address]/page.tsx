import type { Network } from "@akashnetwork/network-store";
import type { Metadata } from "next";
import { z } from "zod";

import AddressLayout from "./AddressLayout";
import { AddressPageView } from "./AddressPageView";

import { serverEnvConfig } from "@/config/server-env.config";
import { createLogger } from "@/lib/createLogger/createLogger";
import { createNetworkSearchParamsSchema } from "@/lib/networkSearchParams/networkSearchParams";
import { notFoundOnMalformedId } from "@/lib/notFoundOnMalformedId/notFoundOnMalformedId";
import { serverFetch } from "@/lib/serverFetch";
import { UrlService } from "@/lib/urlUtils";
import { serverApiUrlService } from "@/services/api-url/server-api-url.service";
import type { AddressDetail } from "@/types";

const logger = createLogger({ context: "AddressDetailPage" });

const AddressDetailPageSchema = z.object({
  params: z.object({
    address: z.string()
  }),
  searchParams: createNetworkSearchParamsSchema(serverEnvConfig.NEXT_PUBLIC_DEFAULT_NETWORK_ID)
});
type ParsedAddressDetailProps = z.infer<typeof AddressDetailPageSchema>;
type AddressDetailPageProps = {
  params: Promise<ParsedAddressDetailProps["params"]>;
  searchParams: Promise<ParsedAddressDetailProps["searchParams"]>;
};

export async function generateMetadata({ params }: AddressDetailPageProps): Promise<Metadata> {
  const { address } = await params;
  const url = `https://stats.akash.network${UrlService.address(address)}`;

  return {
    title: `Account ${address}`,
    alternates: {
      canonical: url
    },
    openGraph: {
      url
    }
  };
}

async function fetchAddressData(address: string, network: Network["id"]): Promise<AddressDetail | null> {
  const apiUrl = serverApiUrlService.getBaseApiUrlFor(network);
  const response = await serverFetch(`${apiUrl}/v1/addresses/${address}`);

  notFoundOnMalformedId(response);

  logger.debug({ event: "FETCHING_ADDRESS_DATA", address, network, status: response.status });

  if (!response.ok && response.status !== 404) {
    logger.error({ event: "ADDRESS_FETCH_ERROR", address, network, status: response.status });
    throw new Error(`Error fetching address data: ${address}`);
  } else if (response.status === 404) {
    return null;
  }

  return response.json();
}

export default async function AddressDetailPage(props: AddressDetailPageProps) {
  const [params, searchParams] = await Promise.all([props.params, props.searchParams]);
  const {
    params: { address },
    searchParams: { network }
  } = AddressDetailPageSchema.parse({ params, searchParams });
  const addressDetail = await fetchAddressData(address, network);

  return (
    <AddressLayout page="address" address={address}>
      <AddressPageView address={address} addressDetail={addressDetail} />
    </AddressLayout>
  );
}
