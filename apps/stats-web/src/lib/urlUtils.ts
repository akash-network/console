import type { ProposalFilters } from "@/lib/proposals";
import type { TransactionFilters } from "@/lib/transactionFilters/transactionFilters";
import { toTransactionSearchParams } from "@/lib/transactionFilters/transactionFilters";
import { networkStore } from "@/store/network.store";

export class UrlService {
  static home = () => "/";
  static graph = (snapshot: string) => `/graph/${snapshot}`;
  static providerGraph = (snapshot: string) => `/provider-graph/${snapshot}`;
  static blocks = (page: { before?: number } = {}) => `/blocks${appendSearchParams(page)}`;
  static block = (height: number) => `/blocks/${height}${appendSearchParams({ network: networkStore.selectedNetworkId })}`;
  static transactions = (filters: TransactionFilters = {}) => `/transactions${appendSearchParams(toTransactionSearchParams(filters))}`;
  static transactionTrends = () => "/transactions/trends";
  static transaction = (hash: string) => `/transactions/${hash}${appendSearchParams({ network: networkStore.selectedNetworkId })}`;
  static accounts = () => "/accounts";
  static activeAccounts = () => "/accounts/active";
  static network = () => "/network";
  static tokens = () => "/tokens";
  static token = (denom: string) =>
    `/tokens/${denom.split("/").map(encodeURIComponent).join("/")}${appendSearchParams({ network: networkStore.selectedNetworkId })}`;
  static chains = () => "/chains";
  static chain = (channel: number) => `/chains/${channel}${appendSearchParams({ network: networkStore.selectedNetworkId })}`;
  static address = (address: string) => `/addresses/${address}${appendSearchParams({ network: networkStore.selectedNetworkId })}`;
  static addressActivity = (address: string) => `/addresses/${address}/activity${appendSearchParams({ network: networkStore.selectedNetworkId })}`;
  static addressTransactions = (address: string) => `/addresses/${address}/transactions${appendSearchParams({ network: networkStore.selectedNetworkId })}`;
  static addressDeployments = (address: string) => `/addresses/${address}/deployments${appendSearchParams({ network: networkStore.selectedNetworkId })}`;
  static deployment = (owner: string, dseq: string) =>
    `/addresses/${owner}/deployments/${dseq}${appendSearchParams({ network: networkStore.selectedNetworkId })}`;
  static validators = () => "/validators";
  static validatorConcentration = () => "/validators/concentration";
  static validator = (address: string) => `/validators/${address}${appendSearchParams({ network: networkStore.selectedNetworkId })}`;
  static validatorStake = (address: string) => `/validators/${address}/stake${appendSearchParams({ network: networkStore.selectedNetworkId })}`;
  static validatorVotes = (address: string) => `/validators/${address}/votes${appendSearchParams({ network: networkStore.selectedNetworkId })}`;
  static proposals = (filters: ProposalFilters = {}) => `/proposals${appendSearchParams(filters)}`;
  static proposal = (id: number) => `/proposals/${id}`;
  static proposalVotes = (id: number) => `/proposals/${id}/votes`;
  static bme = () => "/bme";
  static bmeGraph = (snapshot: string) => `/bme-graph/${snapshot}`;
  static solanaMigration = () => "/solana-migration";
  static solanaMigrationGraph = (snapshot: string) => `/solana-migration-graph/${snapshot}`;
  static frozenWallets = () => "/frozen-wallets";
}

export function appendSearchParams(params: { [key: string]: string | number | boolean | undefined }) {
  const urlParams = new URLSearchParams("");
  Object.keys(params).forEach(p => {
    const value = params[p];
    if (value) {
      urlParams.set(p, value.toString());
    }
  });

  const res = urlParams.toString();

  return res ? `?${res}` : res;
}

export function removeEmptyFilters(obj: { [key: string]: string }) {
  const copy = { ...obj };
  Object.keys(copy).forEach(key => {
    if (copy[key] === "*") {
      delete copy[key];
    }
  });

  return copy;
}
