import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AccountSeeder } from "@src/genesis/account-seeder.service";
import type { BalanceSnapshot } from "@src/genesis/balance-snapshot";
import { BalanceSnapshotSeeder } from "@src/genesis/balance-snapshot-seeder.service";
import type { ParsedBalance } from "@src/genesis/genesis-schema";
import type { BalanceWriter } from "@src/pipeline/balance/balance-writer.service";
import { UNTRACKED_ACCOUNT_ADDRESSES } from "@src/pipeline/balance/module-address-registry";
import type { ChainTransaction } from "@src/providers/db.provider";

import { buildParsedGenesis } from "@test/fakes/genesis-fixtures";

const SNAPSHOT_HEIGHT = 5000;
const KNOWN_ADDRESSES = ["akash1alice", "akash1bob", "akash1carol"];

describe(BalanceSnapshotSeeder.name, () => {
  it("writes one entry per holding that moves it from its genesis amount to the chain's", async () => {
    const { seeder, tx, balanceWriter, genesis, snapshot } = setup({
      genesisBalances: [holding("akash1alice", ["uakt", "100"]), holding("akash1bob", ["uakt", "40"])],
      chainBalances: [holding("akash1alice", ["uakt", "130"]), holding("akash1bob", ["uakt", "15"])]
    });

    await seeder.seed(tx, genesis, snapshot);

    expect(balanceWriter.write).toHaveBeenCalledWith(tx, [
      entry({ accountId: idOf("akash1alice"), delta: 30n, eventIndex: 0 }),
      entry({ accountId: idOf("akash1bob"), delta: -25n, eventIndex: 1 })
    ]);
  });

  it("credits the whole balance of a holding that did not exist at genesis", async () => {
    const { seeder, tx, balanceWriter, genesis, snapshot } = setup({
      genesisBalances: [holding("akash1alice", ["uakt", "100"])],
      chainBalances: [holding("akash1alice", ["uakt", "100"], ["ibc/ATOM", "7"]), holding("akash1carol", ["uakt", "9"])]
    });

    await seeder.seed(tx, genesis, snapshot);

    expect(balanceWriter.write).toHaveBeenCalledWith(tx, [
      entry({ accountId: idOf("akash1alice"), denom: "ibc/ATOM", delta: 7n, eventIndex: 0 }),
      entry({ accountId: idOf("akash1carol"), delta: 9n, eventIndex: 1 })
    ]);
  });

  it("debits the whole genesis balance of a holding the chain no longer has", async () => {
    const { seeder, tx, balanceWriter, genesis, snapshot } = setup({
      genesisBalances: [holding("akash1alice", ["uakt", "100"], ["ibc/ATOM", "7"]), holding("akash1bob", ["uakt", "40"])],
      chainBalances: [holding("akash1alice", ["uakt", "100"])]
    });

    await seeder.seed(tx, genesis, snapshot);

    expect(balanceWriter.write).toHaveBeenCalledWith(tx, [
      entry({ accountId: idOf("akash1alice"), denom: "ibc/ATOM", delta: -7n, eventIndex: 0 }),
      entry({ accountId: idOf("akash1bob"), delta: -40n, eventIndex: 1 })
    ]);
  });

  it("writes nothing for a holding the chain still has at its genesis amount", async () => {
    const { seeder, tx, balanceWriter, accountSeeder, genesis, snapshot } = setup({
      genesisBalances: [holding("akash1alice", ["uakt", "100"])],
      chainBalances: [holding("akash1alice", ["uakt", "100"])]
    });

    await seeder.seed(tx, genesis, snapshot);

    expect(accountSeeder.internAddresses).toHaveBeenCalledWith(tx, []);
    expect(balanceWriter.write).toHaveBeenCalledWith(tx, []);
  });

  it("orders the entries by address and then denom, whatever order the snapshot lists them in", async () => {
    const { seeder, tx, balanceWriter, genesis, snapshot } = setup({
      genesisBalances: [],
      chainBalances: [holding("akash1bob", ["uakt", "2"], ["ibc/ATOM", "1"]), holding("akash1alice", ["uakt", "4"], ["ibc/ATOM", "3"])]
    });

    await seeder.seed(tx, genesis, snapshot);

    expect(balanceWriter.write).toHaveBeenCalledWith(tx, [
      entry({ accountId: idOf("akash1alice"), denom: "ibc/ATOM", delta: 3n, eventIndex: 0 }),
      entry({ accountId: idOf("akash1alice"), denom: "uakt", delta: 4n, eventIndex: 1 }),
      entry({ accountId: idOf("akash1bob"), denom: "ibc/ATOM", delta: 1n, eventIndex: 2 }),
      entry({ accountId: idOf("akash1bob"), denom: "uakt", delta: 2n, eventIndex: 3 })
    ]);
  });

  it("leaves out the untracked system accounts on both sides", async () => {
    const [feeCollector, distribution] = [...UNTRACKED_ACCOUNT_ADDRESSES];
    const { seeder, tx, balanceWriter, accountSeeder, genesis, snapshot } = setup({
      genesisBalances: [holding(feeCollector, ["uakt", "5"])],
      chainBalances: [holding(distribution, ["uakt", "900"]), holding("akash1alice", ["uakt", "1"])]
    });

    await seeder.seed(tx, genesis, snapshot);

    expect(accountSeeder.internAddresses).toHaveBeenCalledWith(tx, ["akash1alice"]);
    expect(balanceWriter.write).toHaveBeenCalledWith(tx, [entry({ accountId: idOf("akash1alice"), delta: 1n, eventIndex: 0 })]);
  });

  it("adds up a holding the snapshot lists more than once", async () => {
    const { seeder, tx, balanceWriter, genesis, snapshot } = setup({
      genesisBalances: [holding("akash1alice", ["uakt", "100"])],
      chainBalances: [holding("akash1alice", ["uakt", "60"]), holding("akash1alice", ["uakt", "50"])]
    });

    await seeder.seed(tx, genesis, snapshot);

    expect(balanceWriter.write).toHaveBeenCalledWith(tx, [entry({ accountId: idOf("akash1alice"), delta: 10n, eventIndex: 0 })]);
  });

  it("throws when an address was not interned", async () => {
    const { seeder, tx, accountSeeder, genesis, snapshot } = setup({ genesisBalances: [], chainBalances: [holding("akash1alice", ["uakt", "1"])] });
    accountSeeder.internAddresses.mockResolvedValue(new Map());

    await expect(seeder.seed(tx, genesis, snapshot)).rejects.toThrow("No interned account id for address akash1alice");
  });

  function idOf(address: string) {
    return KNOWN_ADDRESSES.indexOf(address) + 1;
  }

  function holding(address: string, ...coins: [denom: string, amount: string][]): ParsedBalance {
    return { address, coins: coins.map(([denom, amount]) => ({ denom, amount })) };
  }

  function entry(input: { accountId: number; denom?: string; delta: bigint; eventIndex: number }) {
    return { counterpartyAccountId: null, denom: "uakt", reason: "unrecorded_history", height: SNAPSHOT_HEIGHT, txIndex: null, ...input };
  }

  function setup(input: { genesisBalances: ParsedBalance[]; chainBalances: ParsedBalance[] }) {
    const accountSeeder = mock<AccountSeeder>();
    accountSeeder.internAddresses.mockImplementation(async (_tx, addresses) => new Map(addresses.map(address => [address, idOf(address)])));
    const balanceWriter = mock<BalanceWriter>();
    const seeder = new BalanceSnapshotSeeder(accountSeeder, balanceWriter);
    const genesis = { ...buildParsedGenesis(), balances: input.genesisBalances };
    const snapshot: BalanceSnapshot = { chainId: "sandbox-2", height: SNAPSHOT_HEIGHT, balances: input.chainBalances };
    return { seeder, tx: mock<ChainTransaction>(), accountSeeder, balanceWriter, genesis, snapshot };
  }
});
