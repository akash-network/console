import { Lease } from "@akashnetwork/database/dbSchemas/akash";
import { inject, singleton } from "tsyringe";

import { USDC_IBC_DENOMS } from "@src/billing/config/network.config";
import type { CoreConfig } from "@src/core/providers/config.provider";
import { CORE_CONFIG } from "@src/core/providers/config.provider";
import { type FallbackLeaseListResponse } from "@src/deployment/http-schemas/lease-rpc.schema";
import { DatabaseLeaseListParams, LeaseRepository } from "@src/deployment/repositories/lease/lease.repository";

/** The index only records whether a lease closed, so it cannot tell which lease is reclaiming or ran out of funds. */
const INDEXED_LEASE_STATES = ["active", "closed"];

@singleton()
export class FallbackLeaseReaderService {
  readonly #coreConfig: CoreConfig;

  constructor(
    private readonly leaseRepository: LeaseRepository,
    @inject(CORE_CONFIG) coreConfig: CoreConfig
  ) {
    this.#coreConfig = coreConfig;
  }

  public async list(params: DatabaseLeaseListParams): Promise<FallbackLeaseListResponse> {
    const { skip = 0, limit = 100, key } = params;

    if (params.state && !INDEXED_LEASE_STATES.includes(params.state)) {
      return { leases: [], pagination: { next_key: null, total: "0" } };
    }

    const page = await this.leaseRepository.findLeasesWithPagination(params);

    const transformedLeases = page.rows.map(lease => this.transformLease(lease));

    // Calculate next_key similar to HTTP service
    const offset = key ? parseInt(key, 10) || 0 : skip;
    const hasMore = "total" in page ? offset + limit < page.total : page.hasNextPage;
    const nextKey = hasMore ? (offset + limit).toString() : null;

    return {
      leases: transformedLeases,
      pagination: {
        next_key: nextKey,
        total: "total" in page ? page.total.toString() : "0"
      }
    };
  }

  async findByDeployments({ owners, dseqs }: { owners: string[]; dseqs: string[] }): Promise<FallbackLeaseListResponse["leases"]> {
    const leases = await this.leaseRepository.findByDeployments({ owners, dseqs });

    return leases.map(lease => this.transformLease(lease));
  }

  private transformLease(lease: Lease): FallbackLeaseListResponse["leases"][number] {
    const isActive = !lease.closedHeight;
    const state = isActive ? "active" : "closed";
    const mappedDenom = this.mapDenom(lease.denom);

    return {
      lease: {
        id: {
          owner: lease.owner,
          dseq: lease.dseq,
          gseq: lease.gseq,
          oseq: lease.oseq,
          provider: lease.providerAddress,
          bseq: lease.bseq
        },
        state,
        price: {
          denom: mappedDenom,
          amount: lease.price.toFixed(18)
        },
        created_at: lease.createdHeight.toString(),
        closed_on: lease.closedHeight?.toString() || "0",
        reason: undefined // Optional field, not available in database lease
      },
      escrow_payment: {
        id: {
          aid: {
            scope: "deployment",
            xid: `${lease.owner}/${lease.dseq}`
          },
          xid: `${lease.gseq}/${lease.oseq}/${lease.providerAddress}`
        },
        state: {
          owner: lease.providerAddress,
          state: isActive ? "open" : "closed",
          rate: {
            denom: mappedDenom,
            amount: lease.price.toFixed(18)
          },
          balance: {
            denom: mappedDenom,
            amount: "0.000000000000000000"
          },
          unsettled: {
            denom: mappedDenom,
            amount: "0.000000000000000000"
          },
          withdrawn: {
            denom: mappedDenom,
            amount: lease.withdrawnAmount.toFixed(18)
          }
        }
      }
    };
  }

  private mapDenom(denom: string): string {
    if (denom === "uusdc") {
      const network = this.#coreConfig.NETWORK;
      if (network === "mainnet") {
        return USDC_IBC_DENOMS.mainnetId;
      } else if (network === "sandbox") {
        return USDC_IBC_DENOMS.sandboxId;
      }
      return USDC_IBC_DENOMS.mainnetId;
    }
    return denom;
  }
}
