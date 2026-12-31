import {
  AttestationRecord,
  AuditorRecord,
  ProviderBondRecord,
  ProviderSnapshotRecord,
  ProviderVerificationGraceRecord
} from "@akashnetwork/chain-sdk/private-types/akash.v1";
import type { ProviderVerificationGlobalState, ProviderVerificationProviderState } from "@akashnetwork/provider-verification";
import { describe, expect, it } from "vitest";

import { mapProviderVerificationGlobalState, mapProviderVerificationProviderState } from "./providerVerificationStateMapper";

const observedBlockTime = new Date("2026-08-24T12:00:00.000Z");

describe("providerVerificationStateMapper", () => {
  it("maps provider aggregates without losing bytes or bigint values", () => {
    const state = {
      provider: "akash1provider",
      observedHeight: "1234",
      attestations: [
        {
          provider: "akash1provider",
          auditor: "akash1auditor",
          tier: 2,
          capabilities: [3, 4],
          evidenceHash: Uint8Array.from([1, 2]),
          fee: { denom: "uakt", amount: "10" },
          feeStatus: 1,
          createdAt: new Date("2026-08-01T00:00:00.000Z"),
          expiresAt: new Date("2027-08-01T00:00:00.000Z"),
          status: 1,
          voidedReason: 0,
          deposit: { denom: "uakt", amount: "20" },
          depositStatus: 1,
          auditEscrowId: 9007199254740993n,
          faultAttribution: 0
        }
      ],
      auditEscrows: [],
      bond: {
        provider: "akash1provider",
        bondedAmount: { denom: "uakt", amount: "100" },
        unbondingEntries: [],
        slashed: false,
        lastSlashTime: undefined
      },
      requiredBondForCurrentTier: { denom: "uakt", amount: "80" },
      grace: null,
      maintenances: [],
      snapshot: {
        provider: "akash1provider",
        snapshotHash: Uint8Array.from([9, 8]),
        resourceSummary: {
          totalGpus: 1,
          totalVcpus: 16,
          totalMemoryMb: 32768n,
          totalStorageMb: 1000000n,
          activeLeases: 4,
          softwareVersion: "v0.16.0",
          softwareSignature: new Uint8Array(),
          softwareIdentity: undefined
        },
        postedAt: new Date("2026-08-24T11:00:00.000Z"),
        snapshotTimestamp: new Date("2026-08-24T10:59:00.000Z"),
        complianceDeadline: new Date("2026-08-25T11:00:00.000Z"),
        suspended: false
      }
    } as ProviderVerificationProviderState;

    const rows = mapProviderVerificationProviderState(state, observedBlockTime);

    expect(rows.attestations[0]).toMatchObject({
      feeAmount: "10",
      feeDenom: "uakt",
      depositDenom: "uakt",
      depositAmount: "20",
      auditEscrowId: "9007199254740993",
      evidenceHash: Buffer.from([1, 2]),
      observedHeight: 1234
    });
    expect(rows.attestationCapabilities).toEqual([
      expect.objectContaining({ capability: 3, provider: "akash1provider", auditor: "akash1auditor" }),
      expect.objectContaining({ capability: 4, provider: "akash1provider", auditor: "akash1auditor" })
    ]);
    expect(rows.bond).toMatchObject({ bondedDenom: "uakt", lastSlashTime: null, bondedAmount: "100", requiredForCurrentTierAmount: "80" });
    expect(rows.snapshot).toMatchObject({
      snapshotHash: Buffer.from([9, 8]),
      totalMemoryMb: "32768",
      softwareSignature: null,
      softwareIdentityVersion: null,
      softwareArtifactRef: null,
      softwareDigestAlgorithm: null,
      softwareSignatureType: null,
      softwareSignatureRef: null,
      softwarePublicKeyRef: null
    });
    expect(rows.tierState).toEqual({ effectiveTier: 2, maxPlacementTier: 2, snapshotState: "current" });
  });

  it("keeps the software signature, artifact and digest together", () => {
    const snapshot = ProviderSnapshotRecord.fromPartial({
      postedAt: observedBlockTime,
      snapshotTimestamp: observedBlockTime,
      complianceDeadline: observedBlockTime,
      resourceSummary: {
        softwareIdentity: {
          version: "v1",
          artifactRef: "provider:1",
          digestAlgorithm: "sha256",
          digest: Uint8Array.of(1),
          signatureType: "ed25519",
          signature: Uint8Array.of(2),
          signatureRef: "artifact.sig",
          publicKeyRef: "provider.pub"
        }
      }
    });
    expect(mapProviderVerificationProviderState(providerState({ snapshot }), observedBlockTime).snapshot).toMatchObject({
      softwareIdentityVersion: "v1",
      softwareArtifactRef: "provider:1",
      softwareDigestAlgorithm: "sha256",
      softwareDigest: Buffer.from([1]),
      softwareSignatureType: "ed25519",
      softwareIdentitySignature: Buffer.from([2]),
      softwareSignatureRef: "artifact.sig",
      softwarePublicKeyRef: "provider.pub"
    });
  });

  it("keeps absent amounts distinct from missing required collateral", () => {
    const bond = ProviderBondRecord.fromPartial({ unbondingEntries: [{ completionTime: observedBlockTime }] });
    const attestations = [AttestationRecord.fromPartial({ createdAt: observedBlockTime, expiresAt: observedBlockTime })];
    const state = providerState({ bond, attestations });
    expect(() => mapProviderVerificationProviderState(state, observedBlockTime)).toThrow("requiredBondForCurrentTier is missing");
    const rows = mapProviderVerificationProviderState({ ...state, requiredBondForCurrentTier: { denom: "uakt", amount: "1" } }, observedBlockTime);
    expect(rows.bond).toMatchObject({ bondedDenom: "", bondedAmount: "0", lastSlashTime: null });
    expect(rows.bondUnbondingEntries).toMatchObject([{ entryIndex: 0, denom: "", amount: "0", completionTime: observedBlockTime }]);
    expect(rows.attestations).toMatchObject([{ feeDenom: "", feeAmount: "0", depositDenom: "", depositAmount: "0" }]);
  });

  it("preserves grace discrepancy IDs above the safe integer range", () => {
    const grace = ProviderVerificationGraceRecord.fromPartial({
      id: 8n,
      provider: "akash1provider",
      startedAt: observedBlockTime,
      expiresAt: observedBlockTime,
      sourceDiscrepancyIds: [9007199254740993n]
    });
    const rows = mapProviderVerificationProviderState(providerState({ grace }), observedBlockTime);
    expect(rows.grace).toMatchObject({ id: "8", provider: "akash1provider" });
    expect(rows.graceDiscrepancies).toEqual([{ graceId: "8", discrepancyId: "9007199254740993", observedHeight: 1, observedBlockTime }]);
  });

  it("allows height zero and empty provider state", () => {
    expect(mapProviderVerificationProviderState(providerState({ observedHeight: "0" }), observedBlockTime)).toMatchObject({
      observedHeight: 0,
      observedBlockTime,
      bond: null,
      bondUnbondingEntries: [],
      grace: null,
      graceDiscrepancies: [],
      snapshot: null
    });
  });

  it.each(["-1", "1.5", "9007199254740992"])("rejects invalid observation height %s", observedHeight => {
    expect(() => mapProviderVerificationProviderState(providerState({ observedHeight }), observedBlockTime)).toThrow(
      "Invalid provider verification observation height"
    );
  });

  it("rejects invalid block and record timestamps", () => {
    const invalid = new Date(NaN);
    expect(() => mapProviderVerificationProviderState(providerState(), invalid)).toThrow("Invalid provider verification observation block time");
    const attestation = AttestationRecord.fromPartial({ createdAt: invalid, expiresAt: observedBlockTime });
    expect(() => mapProviderVerificationProviderState(providerState({ attestations: [attestation] }), observedBlockTime)).toThrow(
      "attestation.createdAt is missing"
    );
    expect(() =>
      mapProviderVerificationProviderState(
        providerState({ attestations: [{ ...attestation, createdAt: observedBlockTime, expiresAt: undefined }] }),
        observedBlockTime
      )
    ).toThrow("attestation.expiresAt is missing");
    const snapshot = ProviderSnapshotRecord.fromPartial({});
    expect(() => mapProviderVerificationProviderState(providerState({ snapshot }), observedBlockTime)).toThrow("snapshot.resourceSummary is missing");
  });

  it("maps auditor bond and metadata when parameters are absent", () => {
    const auditor = AuditorRecord.fromPartial({
      address: "akash1auditor",
      registeredAt: observedBlockTime,
      renewalDeadline: observedBlockTime,
      metadataHash: Uint8Array.of(9),
      discrepancyCount: 3n
    });
    const rows = mapProviderVerificationGlobalState({ params: null, auditors: [auditor], observedHeight: "10", discrepancies: [] }, observedBlockTime);
    expect(rows.params).toBeNull();
    expect(rows.auditors).toMatchObject([
      {
        address: "akash1auditor",
        bondDenom: "",
        bondAmount: "0",
        metadataHash: Buffer.from([9]),
        discrepancyCount: "3",
        bondUnbondingCompletionTime: null,
        observedHeight: 10
      }
    ]);
  });

  it("serializes verification params and global bigint identities", () => {
    const state = {
      observedHeight: "99",
      params: { verificationModuleActive: true },
      auditors: [],
      discrepancies: [
        {
          id: 9007199254740995n,
          provider: "akash1provider",
          auditorA: "akash1a",
          auditorATier: 1,
          auditorB: "akash1b",
          auditorBTier: 3,
          timestamp: observedBlockTime,
          resolutionStatus: 1,
          resolutionProposalId: 0n,
          graceRecordId: 12n,
          resolutionReason: 0,
          faultAttribution: 0,
          resolutionEvidenceHash: new Uint8Array()
        }
      ]
    } as unknown as ProviderVerificationGlobalState;

    const rows = mapProviderVerificationGlobalState(state, observedBlockTime);

    expect(rows.params).toMatchObject({ id: 1, observedHeight: 99, params: { verification_module_active: true } });
    expect(rows.discrepancies[0]).toMatchObject({ id: "9007199254740995", graceRecordId: "12", resolutionEvidenceHash: null });
  });

  it("persists an inactive verification module as false", () => {
    const state = {
      observedHeight: "100",
      params: { verificationModuleActive: false },
      auditors: [],
      discrepancies: []
    } as unknown as ProviderVerificationGlobalState;

    const rows = mapProviderVerificationGlobalState(state, observedBlockTime);

    expect(rows.params?.params).toMatchObject({ verification_module_active: false });
  });

  it("rejects incomplete chain records instead of inventing timestamps", () => {
    const state = providerState({ maintenances: [{ record: undefined, status: 1 }] });

    expect(() => mapProviderVerificationProviderState(state, observedBlockTime)).toThrow("maintenance.record is missing");
  });
});

function providerState(overrides: Partial<ProviderVerificationProviderState> = {}): ProviderVerificationProviderState {
  return {
    provider: "akash1provider",
    observedHeight: "1",
    attestations: [],
    auditEscrows: [],
    bond: null,
    requiredBondForCurrentTier: null,
    grace: null,
    snapshot: null,
    maintenances: [],
    ...overrides
  };
}
