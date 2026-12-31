import { QueryDeploymentsRequest, QueryDeploymentsResponse } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { QueryLeasesRequest, QueryLeasesResponse } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import { fromHex, toBase64 } from "@cosmjs/encoding";
import { describe, expect, it } from "vitest";

import { decFromString } from "@src/akash/dec";
import {
  ACTIVE_DEPLOYMENTS_PATH,
  decodeActiveDeployments,
  decodeOpenLeases,
  encodeActiveDeploymentsRequest,
  encodeOpenLeasesRequest,
  OPEN_LEASE_STATES,
  OPEN_LEASES_PATH
} from "@src/jobs/escrow-check/escrow-chain-query";

describe("escrow chain queries", () => {
  it("asks the deployment and market modules for their active deployments and their active and reclaiming leases", () => {
    expect(ACTIVE_DEPLOYMENTS_PATH).toBe("/akash.deployment.v1beta4.Query/Deployments");
    expect(OPEN_LEASES_PATH).toBe("/akash.market.v1beta5.Query/Leases");
    expect(OPEN_LEASE_STATES).toEqual(["active", "reclaiming"]);
  });

  it("requests a page of active deployments from the given page key", () => {
    const request = QueryDeploymentsRequest.decode(fromHex(encodeActiveDeploymentsRequest(new Uint8Array([7, 8]))));

    expect(request.filters?.state).toBe("active");
    expect(request.pagination).toMatchObject({ key: new Uint8Array([7, 8]), limit: 500n, countTotal: false });
  });

  it("requests a page of leases in the given state from the given page key", () => {
    const request = QueryLeasesRequest.decode(fromHex(encodeOpenLeasesRequest("reclaiming", new Uint8Array([9]))));

    expect(request.filters?.state).toBe("reclaiming");
    expect(request.pagination).toMatchObject({ key: new Uint8Array([9]), limit: 500n, countTotal: false });
  });

  it("reads each deployment's escrow funds as the sum of its fund entries", () => {
    const value = toBase64(
      QueryDeploymentsResponse.encode(
        QueryDeploymentsResponse.fromPartial({
          deployments: [
            {
              deployment: { id: { owner: "akash1owner", dseq: 42n } },
              escrowAccount: {
                state: {
                  funds: [
                    { denom: "uact", amount: "100.5" },
                    { denom: "uact", amount: "0.25" }
                  ]
                }
              }
            },
            { deployment: { id: { owner: "akash1other", dseq: 43n } } }
          ],
          pagination: { nextKey: new Uint8Array([1, 2, 3]), total: 0n }
        })
      ).finish()
    );

    expect(decodeActiveDeployments(value)).toEqual({
      items: [
        { owner: "akash1owner", dseq: "42", funds: decFromString("100.75") },
        { owner: "akash1other", dseq: "43", funds: 0n }
      ],
      nextKey: new Uint8Array([1, 2, 3])
    });
  });

  it("reads each lease's escrow payment", () => {
    const value = toBase64(
      QueryLeasesResponse.encode(
        QueryLeasesResponse.fromPartial({
          leases: [
            {
              lease: { id: { owner: "akash1owner", dseq: 42n, gseq: 2, oseq: 3, bseq: 1, provider: "akash1provider" } },
              escrowPayment: { state: { withdrawn: { denom: "uact", amount: "478876" }, balance: { denom: "uact", amount: "0.349" } } }
            },
            { lease: { id: { owner: "akash1owner", dseq: 43n, gseq: 1, oseq: 1, provider: "akash1provider" } } }
          ]
        })
      ).finish()
    );

    expect(decodeOpenLeases(value)).toEqual({
      items: [
        {
          owner: "akash1owner",
          dseq: "42",
          gseq: 2,
          oseq: 3,
          bseq: 1,
          provider: "akash1provider",
          withdrawn: decFromString("478876"),
          balance: decFromString("0.349")
        },
        { owner: "akash1owner", dseq: "43", gseq: 1, oseq: 1, bseq: 0, provider: "akash1provider", withdrawn: 0n, balance: 0n }
      ],
      nextKey: null
    });
  });

  it("reads entries the chain sent without an id or an escrow state as unnamed and empty", () => {
    const deployments = toBase64(
      QueryDeploymentsResponse.encode(QueryDeploymentsResponse.fromPartial({ deployments: [{}, { deployment: {}, escrowAccount: {} }] })).finish()
    );
    const leases = toBase64(
      QueryLeasesResponse.encode(
        QueryLeasesResponse.fromPartial({ leases: [{}, { lease: {}, escrowPayment: {} }, { lease: {}, escrowPayment: { state: {} } }] })
      ).finish()
    );
    const unnamedLease = { owner: "", dseq: "", gseq: 0, oseq: 0, bseq: 0, provider: "", withdrawn: 0n, balance: 0n };

    expect(decodeActiveDeployments(deployments).items).toEqual([
      { owner: "", dseq: "", funds: 0n },
      { owner: "", dseq: "", funds: 0n }
    ]);
    expect(decodeOpenLeases(leases).items).toEqual([unnamedLease, unnamedLease, unnamedLease]);
  });

  it("reads an empty answer as an empty last page", () => {
    expect(decodeActiveDeployments(null)).toEqual({ items: [], nextKey: null });
    expect(decodeOpenLeases(null)).toEqual({ items: [], nextKey: null });
  });
});
