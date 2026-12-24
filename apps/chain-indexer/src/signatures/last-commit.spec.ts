import { toBech32 } from "@cosmjs/encoding";
import { describe, expect, it } from "vitest";

import type { RpcBlockResult, RpcCommitSignature, RpcEvent } from "@src/rpc/rpc-types";
import { parseLastCommit } from "@src/signatures/last-commit";

const SIGNER_A = "B1852D17FA66B5382A8F770725CC5B228B357750";
const SIGNER_B = "356663F1CF647352E5CDA7318C682C4513931E7C";
const ABSENT_C = "3B8CB3CF4B640911262089180D77A53D9C19B4EE";
const ABSENT_D = "3566637E0F64735CC9A4D8E3B1B1A4A5C1B6F0A2";

describe(parseLastCommit.name, () => {
  it("returns the precommits of the previous height, split by flag", () => {
    const commit = parseLastCommit(
      buildBlock({
        height: 30_046_261,
        signatures: [commitSignature(SIGNER_A), nilSignature(SIGNER_B)]
      }),
      []
    );

    expect(commit).toEqual({ height: 30_046_260, signed: [SIGNER_A], nil: [SIGNER_B], missed: [], unidentifiedMissedCount: 0 });
  });

  it("names the absent validators by the liveness events of the same block", () => {
    const commit = parseLastCommit(buildBlock({ signatures: [commitSignature(SIGNER_A), absentSignature(), absentSignature()] }), [
      liveness(ABSENT_C),
      liveness(ABSENT_D)
    ]);

    expect(commit).toMatchObject({ signed: [SIGNER_A], missed: [ABSENT_C, ABSENT_D], unidentifiedMissedCount: 0 });
  });

  it("counts an absent precommit no liveness event names as unidentified", () => {
    const commit = parseLastCommit(buildBlock({ signatures: [commitSignature(SIGNER_A), absentSignature(), absentSignature()] }), [liveness(ABSENT_C)]);

    expect(commit).toMatchObject({ missed: [ABSENT_C], unidentifiedMissedCount: 1 });
  });

  it("reads liveness addresses whose attributes are base64-encoded", () => {
    const encoded: RpcEvent = {
      type: "liveness",
      attributes: [
        { key: btoa("address"), value: btoa(consensusAddress(ABSENT_C)) },
        { key: btoa("missed_blocks"), value: btoa("4") }
      ]
    };

    expect(parseLastCommit(buildBlock({ signatures: [absentSignature()] }), [encoded])).toMatchObject({ missed: [ABSENT_C] });
  });

  it("ignores other block events, malformed liveness addresses and liveness for a validator that did precommit", () => {
    const commit = parseLastCommit(buildBlock({ signatures: [commitSignature(SIGNER_A), absentSignature()] }), [
      { type: "rewards", attributes: [{ key: "address", value: consensusAddress(ABSENT_D) }] },
      { type: "liveness", attributes: [{ key: "address", value: "not-bech32" }] },
      { type: "liveness", attributes: [{ key: "address", value: null }] },
      { type: "liveness", attributes: [{ key: "height", value: consensusAddress(ABSENT_D) }] },
      liveness(SIGNER_A)
    ]);

    expect(commit).toMatchObject({ signed: [SIGNER_A], missed: [], unidentifiedMissedCount: 1 });
  });

  it("counts a validator named by two liveness events once", () => {
    const commit = parseLastCommit(buildBlock({ signatures: [absentSignature()] }), [liveness(ABSENT_C), liveness(ABSENT_C)]);

    expect(commit).toMatchObject({ missed: [ABSENT_C], unidentifiedMissedCount: 0 });
  });

  it("never reports a negative unidentified count when liveness names more validators than were absent", () => {
    const commit = parseLastCommit(buildBlock({ signatures: [absentSignature()] }), [liveness(ABSENT_C), liveness(ABSENT_D)]);

    expect(commit).toMatchObject({ missed: [ABSENT_C, ABSENT_D], unidentifiedMissedCount: 0 });
  });

  it("uppercases the hex addresses of the precommits", () => {
    const commit = parseLastCommit(buildBlock({ signatures: [commitSignature(SIGNER_A.toLowerCase()), nilSignature(SIGNER_B.toLowerCase())] }), []);

    expect(commit).toMatchObject({ signed: [SIGNER_A], nil: [SIGNER_B] });
  });

  it("skips a commit or nil entry without an address and an unknown flag", () => {
    const commit = parseLastCommit(
      buildBlock({ signatures: [commitSignature(""), nilSignature(""), { block_id_flag: 0, validator_address: SIGNER_A }, commitSignature(SIGNER_B)] }),
      []
    );

    expect(commit).toEqual({ height: 99, signed: [SIGNER_B], nil: [], missed: [], unidentifiedMissedCount: 0 });
  });

  it("returns null for a block that commits no earlier one", () => {
    expect(parseLastCommit(buildBlock({ signatures: [] }), [])).toBeNull();
  });

  it("returns null for a payload without a last commit", () => {
    const block = buildBlock({ signatures: [commitSignature(SIGNER_A)] });
    delete block.block.last_commit;

    expect(parseLastCommit(block, [])).toBeNull();
  });

  function buildBlock(input: { height?: number; signatures: RpcCommitSignature[] }): RpcBlockResult {
    const height = input.height ?? 100;
    return {
      block_id: { hash: "AA" },
      block: {
        header: { height: String(height), time: "2026-12-20T21:00:38Z", proposer_address: SIGNER_A },
        data: { txs: [] },
        last_commit: { height: String(height - 1), signatures: input.signatures }
      }
    };
  }

  function commitSignature(address: string): RpcCommitSignature {
    return { block_id_flag: 2, validator_address: address };
  }

  function nilSignature(address: string): RpcCommitSignature {
    return { block_id_flag: 3, validator_address: address };
  }

  function absentSignature(): RpcCommitSignature {
    return { block_id_flag: 1, validator_address: "" };
  }

  function liveness(hexAddress: string): RpcEvent {
    return {
      type: "liveness",
      attributes: [
        { key: "address", value: consensusAddress(hexAddress) },
        { key: "missed_blocks", value: "1" },
        { key: "mode", value: "BeginBlock" }
      ]
    };
  }

  function consensusAddress(hexAddress: string): string {
    return toBech32("akashvalcons", Buffer.from(hexAddress, "hex"));
  }
});
