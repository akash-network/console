import type { QueryKey, UseQueryOptions } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import axios from "axios";

import { QueryKeys } from "./queryKeys";

import { ApiUrlService } from "@/lib/apiUtils";
import type { FrozenWalletsDashboardData } from "@/types";

async function getFrozenWalletsDashboardData(): Promise<FrozenWalletsDashboardData> {
  const response = await axios.get(ApiUrlService.frozenWalletsDashboardData());
  return response.data;
}

export function useFrozenWalletsDashboardData(
  options?: Omit<UseQueryOptions<FrozenWalletsDashboardData, Error, FrozenWalletsDashboardData, QueryKey>, "queryKey" | "queryFn">
) {
  return useQuery<FrozenWalletsDashboardData, Error>({
    queryKey: QueryKeys.getFrozenWalletsDashboardDataKey(),
    queryFn: getFrozenWalletsDashboardData,
    ...options
  });
}
