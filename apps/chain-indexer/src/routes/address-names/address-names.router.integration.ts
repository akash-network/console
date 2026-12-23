import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { createApp } from "@src/app";
import { Accounts, Validators } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

const ESCROW_MODULE = "akash14pphss726thpwws3yc458hggufynm9x77l4l2u";
const OSMOSIS_ESCROW = "akash1wsxce0ls59rtj70fwcrxmtmmv32vpgmgqhpp6x";
const GATE_IO = "akash1xunyznpjmj9jv5e2zwngp2qrzmulr2gg4rvesv";

describe("GET /v1/address-names", () => {
  it("names the known addresses the chain has seen, and tells where a published name comes from", async () => {
    const { listNames } = await setup({ accounts: [ESCROW_MODULE, OSMOSIS_ESCROW, GATE_IO, "akash1someone"], validators: [] });

    expect(await listNames()).toEqual([
      { address: ESCROW_MODULE, name: "Deployment escrow", kind: "module", source: null },
      { address: OSMOSIS_ESCROW, name: "IBC escrow, channel-9", kind: "ibc_escrow", source: null },
      { address: GATE_IO, name: "Gate.io", kind: "exchange", source: "https://github.com/DefiLlama/DefiLlama-Adapters/blob/main/projects/gate-io/index.js" }
    ]);
  });

  it("names a validator's own account after the validator", async () => {
    const { listNames } = await setup({
      accounts: [],
      validators: [
        { operatorAddress: "akashvaloper1", accountAddress: "akash1validator", moniker: "Northwind" },
        { operatorAddress: "akashvaloper2", accountAddress: "akash1unnamed", moniker: null },
        { operatorAddress: "akashvaloper3", accountAddress: "akash1blank", moniker: "" },
        { operatorAddress: "akashvaloper4", accountAddress: null, moniker: "Unknown account" }
      ]
    });

    expect(await listNames()).toEqual([{ address: "akash1validator", name: "Northwind", kind: "validator", source: null }]);
  });

  async function setup(input: { accounts: string[]; validators: (typeof Validators.$inferInsert)[] }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(Validators);
    await db.delete(Accounts);
    if (input.accounts.length > 0) await db.insert(Accounts).values(input.accounts.map(address => ({ address })));
    if (input.validators.length > 0) await db.insert(Validators).values(input.validators);

    const app = createApp("api");
    return {
      listNames: async () => {
        const { data } = (await (await app.request("/v1/address-names")).json()) as { data: unknown };
        return data;
      }
    };
  }
});
