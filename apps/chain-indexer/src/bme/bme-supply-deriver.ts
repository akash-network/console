import { asString, parseJsonRecord } from "@src/akash/json";
import { BME_MODULE_ADDRESS, IBC_USDC_DENOMS } from "@src/bme/act-migration-deriver";
import type { BmeChange } from "@src/bme/bme-deriver";
import type { DecodedBlock, DecodedEvent } from "@src/pipeline/decoded-block";

const VAULT_FUNDED_EVENT_TYPE = "akash.bme.v1.EventVaultFunded";
const UAKT_COIN_PATTERN = /^(\d+)uakt$/;
const UACT_COIN_PATTERN = /^(\d+)uact$/;
const INTEGER_PATTERN = /^\d+$/;

/** What one block did to the BME supply totals; every amount is in the u-denom its name carries. */
export interface BmeSupplyDelta {
  height: number;
  uaktBurnedForUact: bigint;
  uactMinted: bigint;
  uactBurnedForUakt: bigint;
  uaktReminted: bigint;
  /** Net uakt the vault gained outside the ledger records: governance or upgrade funding, less the uakt a denom conversion burned straight after receiving it. */
  vaultUaktFunded: bigint;
  /** The vault balance the chain itself reported in this block, which replaces the running balance instead of adjusting it. */
  vaultUaktReported: bigint | null;
}

interface BankMovements {
  uactMintedByConversion: bigint;
  vaultUaktFunded: bigint;
  vaultUaktReported: bigint | null;
}

/**
 * Follows the legacy indexer's accounting so both report the same totals: ledger records move the four
 * counters, and the vault balance and the conversion mints are read from the block-level events only,
 * where a uakt or axlUSDC burn by the BME module followed by a uact mint is one denom conversion.
 */
export function deriveBmeSupplyDelta(block: DecodedBlock, changes: readonly BmeChange[]): BmeSupplyDelta | null {
  const bank = readBankMovements(block.blockEvents);
  const delta: BmeSupplyDelta = {
    height: block.height,
    uaktBurnedForUact: 0n,
    uactMinted: bank.uactMintedByConversion,
    uactBurnedForUakt: 0n,
    uaktReminted: 0n,
    vaultUaktFunded: bank.vaultUaktFunded,
    vaultUaktReported: bank.vaultUaktReported
  };

  for (const change of changes) {
    if (change.kind !== "ledgerRecordExecuted") {
      continue;
    }
    delta.uaktBurnedForUact += BigInt(change.remintCreditAccrued?.amount ?? 0);
    delta.uaktReminted += BigInt(change.remintCreditIssued?.amount ?? 0);
    if (change.minted?.denom === "uact") {
      delta.uactMinted += BigInt(change.minted.amount);
    }
    if (change.burned?.denom === "uact") {
      delta.uactBurnedForUakt += BigInt(change.burned.amount);
    }
  }

  return changesNothing(delta) ? null : delta;
}

function changesNothing(delta: BmeSupplyDelta): boolean {
  return (
    delta.vaultUaktReported === null &&
    delta.uaktBurnedForUact === 0n &&
    delta.uactMinted === 0n &&
    delta.uactBurnedForUakt === 0n &&
    delta.uaktReminted === 0n &&
    delta.vaultUaktFunded === 0n
  );
}

function readBankMovements(blockEvents: readonly DecodedEvent[]): BankMovements {
  const movements: BankMovements = { uactMintedByConversion: 0n, vaultUaktFunded: 0n, vaultUaktReported: null };
  let uaktBurnedByOpenConversion: bigint | null = null;

  for (const event of blockEvents) {
    const amount = event.attributes.amount ?? "";

    if (event.type === VAULT_FUNDED_EVENT_TYPE) {
      movements.vaultUaktReported = reportedVaultUakt(event.attributes.new_vault_balance) ?? movements.vaultUaktReported;
    } else if (event.type === "transfer" && event.attributes.recipient === BME_MODULE_ADDRESS) {
      movements.vaultUaktFunded += uaktOf(amount) ?? 0n;
    } else if (event.type === "burn" && event.attributes.burner === BME_MODULE_ADDRESS) {
      const burnedUakt = uaktOf(amount);
      if (burnedUakt !== null || IBC_USDC_DENOMS.some(denom => amount.endsWith(denom))) {
        uaktBurnedByOpenConversion = burnedUakt ?? 0n;
      }
    } else if (event.type === "coinbase" && event.attributes.minter === BME_MODULE_ADDRESS && uaktBurnedByOpenConversion !== null) {
      const mintedUact = amount.match(UACT_COIN_PATTERN);
      if (mintedUact) {
        movements.uactMintedByConversion += BigInt(mintedUact[1]);
        movements.vaultUaktFunded -= uaktBurnedByOpenConversion;
      }
      uaktBurnedByOpenConversion = null;
    }
  }

  return movements;
}

function uaktOf(amount: string): bigint | null {
  const match = amount.match(UAKT_COIN_PATTERN);
  return match ? BigInt(match[1]) : null;
}

function reportedVaultUakt(raw: string | undefined): bigint | null {
  const balance = parseJsonRecord(raw);
  const amount = asString(balance?.amount);
  return asString(balance?.denom) === "uakt" && amount !== null && INTEGER_PATTERN.test(amount) ? BigInt(amount) : null;
}
