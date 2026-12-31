import {
  AttestationRecord,
  AuditEscrowRecord,
  ProviderBondRecord,
  ProviderSnapshotRecord,
  ProviderVerificationGraceRecord,
  VerificationTier
} from "@akashnetwork/chain-sdk/private-types/akash.v1";
import { ProviderMaintenanceWithStatus } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { Op } from "sequelize";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProviderVerificationRepository } from "./providerVerificationRepository";
import { mapProviderVerificationProviderState, type ProviderVerificationProviderRows } from "./providerVerificationStateMapper";

const mocks = vi.hoisted(() => {
  const transaction = { id: "provider-replacement" };
  const model = () => ({
    bulkCreate: vi.fn().mockResolvedValue([]),
    count: vi.fn().mockResolvedValue(0),
    create: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(0),
    findAll: vi.fn().mockResolvedValue([]),
    findByPk: vi.fn().mockResolvedValue(null),
    update: vi.fn().mockResolvedValue([0]),
    upsert: vi.fn().mockResolvedValue(undefined)
  });
  const connection = {
    query: vi.fn().mockResolvedValue([]),
    transaction: vi.fn(async (callback: (transaction: { id: string }) => Promise<boolean>) => callback(transaction))
  };
  const models = {
    ProviderMaintenance: model(),
    VerificationAttestation: model(),
    VerificationAttestationCapability: model(),
    VerificationAuditEscrow: model(),
    VerificationAuditEscrowCapability: model(),
    VerificationAuditor: model(),
    VerificationBlockEvent: model(),
    VerificationDiscrepancy: model(),
    VerificationGrace: model(),
    VerificationGraceDiscrepancy: model(),
    VerificationParams: model(),
    VerificationProviderBond: model(),
    VerificationProviderBondUnbonding: model(),
    VerificationProviderObservation: model(),
    VerificationProviderSnapshot: model(),
    VerificationProviderTierDemotion: model(),
    VerificationReconcileTarget: { ...model(), sequelize: connection }
  };

  return { connection, models, transaction };
});

vi.mock("@akashnetwork/database/dbSchemas/akash", () => mocks.models);

describe(`${ProviderVerificationRepository.name}.replaceProviderState`, () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.connection.query.mockResolvedValue([]);
    mocks.models.VerificationAuditEscrow.findAll.mockResolvedValue([]);
    mocks.models.VerificationGrace.findAll.mockResolvedValue([]);
    mocks.models.VerificationProviderObservation.findByPk.mockResolvedValue(null);
  });

  it("establishes the first tier observation without emitting a demotion", async () => {
    const rows = providerRows();

    await expect(new ProviderVerificationRepository().replaceProviderState(rows)).resolves.toBe(true);

    expect(mocks.models.VerificationProviderTierDemotion.create).not.toHaveBeenCalled();
    expect(mocks.models.VerificationProviderObservation.upsert).toHaveBeenCalledWith(
      {
        provider: rows.provider,
        observedHeight: rows.observedHeight,
        observedBlockTime: rows.observedBlockTime,
        effectiveTier: rows.tierState.effectiveTier,
        maxPlacementTier: rows.tierState.maxPlacementTier,
        snapshotState: rows.tierState.snapshotState
      },
      { transaction: mocks.transaction }
    );
  });

  it("replaces only the selected provider and its dependent rows in one transaction", async () => {
    const provider = "akash1provider";
    const auditor = "akash1auditor";
    const createdAt = new Date("2026-08-21T00:00:00Z");
    const expiresAt = new Date("2026-09-01T00:00:00Z");
    const rows = mapProviderVerificationProviderState(
      {
        provider,
        observedHeight: "101",
        attestations: [AttestationRecord.fromPartial({ provider, auditor, capabilities: [3], createdAt, expiresAt })],
        auditEscrows: [AuditEscrowRecord.fromPartial({ provider, id: 9n, requestedCapabilities: [3], openedAt: createdAt, expiresAt })],
        bond: ProviderBondRecord.fromPartial({ provider, unbondingEntries: [{ completionTime: expiresAt }] }),
        requiredBondForCurrentTier: { denom: "uakt", amount: "80" },
        grace: ProviderVerificationGraceRecord.fromPartial({ provider, id: 10n, sourceDiscrepancyIds: [11n], startedAt: createdAt, expiresAt }),
        maintenances: [
          ProviderMaintenanceWithStatus.fromPartial({ record: { provider, id: 12n, startsAt: createdAt, openedAt: createdAt, expectedEndsAt: expiresAt } })
        ],
        snapshot: ProviderSnapshotRecord.fromPartial({
          provider,
          resourceSummary: {},
          postedAt: createdAt,
          snapshotTimestamp: createdAt,
          complianceDeadline: expiresAt
        })
      },
      createdAt
    );
    const { models, transaction, connection } = mocks;
    models.VerificationAuditEscrow.findAll.mockResolvedValue([{ id: "7" }]);
    models.VerificationGrace.findAll.mockResolvedValue([{ id: "8" }]);

    await expect(new ProviderVerificationRepository().replaceProviderState(rows)).resolves.toBe(true);

    expect(connection.query).toHaveBeenCalledWith(expect.stringContaining("pg_advisory_xact_lock"), {
      replacements: { key: "provider-verification:provider:akash1provider" },
      transaction
    });
    expect(models.VerificationProviderObservation.findByPk).toHaveBeenCalledWith(provider, {
      attributes: ["observedHeight", "effectiveTier", "maxPlacementTier", "snapshotState"],
      transaction
    });
    for (const model of [models.VerificationAuditEscrow, models.VerificationGrace]) {
      expect(model.findAll).toHaveBeenCalledWith({ attributes: ["id"], where: { provider }, transaction });
    }
    for (const model of [
      models.VerificationAttestationCapability,
      models.VerificationProviderBondUnbonding,
      models.VerificationAttestation,
      models.VerificationAuditEscrow,
      models.VerificationProviderBond,
      models.VerificationGrace,
      models.ProviderMaintenance,
      models.VerificationProviderSnapshot
    ]) {
      expect(model.destroy).toHaveBeenCalledWith({ where: { provider }, transaction });
    }
    expect(models.VerificationAuditEscrowCapability.destroy).toHaveBeenCalledWith({ where: { auditEscrowId: { [Op.in]: ["7"] } }, transaction });
    expect(models.VerificationGraceDiscrepancy.destroy).toHaveBeenCalledWith({ where: { graceId: { [Op.in]: ["8"] } }, transaction });
    expect(models.VerificationAttestation.bulkCreate).toHaveBeenCalledWith(rows.attestations, { transaction });
    expect(models.VerificationAttestationCapability.bulkCreate).toHaveBeenCalledWith(rows.attestationCapabilities, { transaction });
    expect(models.VerificationAuditEscrow.bulkCreate).toHaveBeenCalledWith(rows.auditEscrows, { transaction });
    expect(models.VerificationAuditEscrowCapability.bulkCreate).toHaveBeenCalledWith(rows.auditEscrowCapabilities, { transaction });
    expect(models.VerificationProviderBond.create).toHaveBeenCalledWith(rows.bond, { transaction });
    expect(models.VerificationProviderBondUnbonding.bulkCreate).toHaveBeenCalledWith(rows.bondUnbondingEntries, { transaction });
    expect(models.VerificationGrace.create).toHaveBeenCalledWith(rows.grace, { transaction });
    expect(models.VerificationGraceDiscrepancy.bulkCreate).toHaveBeenCalledWith(rows.graceDiscrepancies, { transaction });
    expect(models.ProviderMaintenance.bulkCreate).toHaveBeenCalledWith(rows.maintenances, { transaction });
    expect(models.VerificationProviderSnapshot.create).toHaveBeenCalledWith(rows.snapshot, { transaction });
  });

  it("does not write empty aggregates or delete unrelated dependent records", async () => {
    await new ProviderVerificationRepository().replaceProviderState(providerRows());

    const { models } = mocks;
    expect(models.VerificationAuditEscrowCapability.destroy).not.toHaveBeenCalled();
    expect(models.VerificationGraceDiscrepancy.destroy).not.toHaveBeenCalled();
    for (const model of [
      models.VerificationAttestation,
      models.VerificationAttestationCapability,
      models.VerificationAuditEscrow,
      models.VerificationAuditEscrowCapability,
      models.VerificationProviderBondUnbonding,
      models.VerificationGraceDiscrepancy,
      models.ProviderMaintenance
    ]) {
      expect(model.bulkCreate).not.toHaveBeenCalled();
    }
    expect(models.VerificationGrace.create).not.toHaveBeenCalled();
    expect(models.VerificationProviderBond.create).not.toHaveBeenCalled();
    expect(models.VerificationProviderSnapshot.create).not.toHaveBeenCalled();
  });

  it("rejects an invalid stored snapshot state before removing evidence", async () => {
    mocks.models.VerificationProviderObservation.findByPk.mockResolvedValue({ observedHeight: 99, snapshotState: "corrupt" });
    await expect(new ProviderVerificationRepository().replaceProviderState(providerRows())).rejects.toThrow(
      "Invalid provider verification snapshot state: corrupt"
    );
    expect(mocks.models.VerificationAttestation.destroy).not.toHaveBeenCalled();
  });

  it("does not report an unchanged tier at a newer height", async () => {
    const rows = providerRows();
    mocks.models.VerificationProviderObservation.findByPk.mockResolvedValue({ observedHeight: 99, ...rows.tierState });
    await expect(new ProviderVerificationRepository().replaceProviderState(rows)).resolves.toBe(true);
    expect(mocks.models.VerificationProviderTierDemotion.create).not.toHaveBeenCalled();
  });

  it("inserts one demotion in the provider replacement transaction", async () => {
    mocks.models.VerificationProviderObservation.findByPk.mockResolvedValue({
      observedHeight: 99,
      effectiveTier: VerificationTier.verification_tier_established,
      maxPlacementTier: VerificationTier.verification_tier_established,
      snapshotState: "current"
    });
    const rows = providerRows({
      tierState: {
        effectiveTier: VerificationTier.verification_tier_verified,
        maxPlacementTier: VerificationTier.verification_tier_identified,
        snapshotState: "stale"
      }
    });

    await expect(new ProviderVerificationRepository().replaceProviderState(rows)).resolves.toBe(true);

    expect(mocks.models.VerificationProviderTierDemotion.create).toHaveBeenCalledTimes(1);
    expect(mocks.models.VerificationProviderTierDemotion.create).toHaveBeenCalledWith(
      {
        provider: rows.provider,
        previousEffectiveTier: VerificationTier.verification_tier_established,
        previousMaxPlacementTier: VerificationTier.verification_tier_established,
        previousSnapshotState: "current",
        currentEffectiveTier: VerificationTier.verification_tier_verified,
        currentMaxPlacementTier: VerificationTier.verification_tier_identified,
        currentSnapshotState: "stale",
        changes: ["tier_gate", "snapshot_eligibility"],
        observedHeight: rows.observedHeight,
        observedBlockTime: rows.observedBlockTime
      },
      { transaction: mocks.transaction }
    );
  });

  it.each([100, 101])("rejects an observation at or below the existing height %s", async observedHeight => {
    mocks.models.VerificationProviderObservation.findByPk.mockResolvedValue({
      observedHeight,
      effectiveTier: VerificationTier.verification_tier_established,
      maxPlacementTier: VerificationTier.verification_tier_established,
      snapshotState: "current"
    });

    await expect(new ProviderVerificationRepository().replaceProviderState(providerRows())).resolves.toBe(false);

    expect(mocks.models.VerificationAttestation.destroy).not.toHaveBeenCalled();
    expect(mocks.models.VerificationProviderTierDemotion.create).not.toHaveBeenCalled();
    expect(mocks.models.VerificationProviderObservation.upsert).not.toHaveBeenCalled();
  });
});

function providerRows(overrides: Partial<ProviderVerificationProviderRows> = {}): ProviderVerificationProviderRows {
  return {
    provider: "akash1provider",
    observedHeight: 100,
    observedBlockTime: new Date("2026-08-24T12:00:00.000Z"),
    tierState: {
      effectiveTier: VerificationTier.verification_tier_established,
      maxPlacementTier: VerificationTier.verification_tier_established,
      snapshotState: "current"
    },
    attestations: [],
    attestationCapabilities: [],
    auditEscrows: [],
    auditEscrowCapabilities: [],
    bond: null,
    bondUnbondingEntries: [],
    grace: null,
    graceDiscrepancies: [],
    maintenances: [],
    snapshot: null,
    ...overrides
  };
}
