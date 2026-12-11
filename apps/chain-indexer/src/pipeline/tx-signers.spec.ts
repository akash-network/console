import { createMultisigThresholdPubkey, encodeEd25519Pubkey, encodeSecp256k1Pubkey, pubkeyToAddress } from "@cosmjs/amino";
import { encodePubkey } from "@cosmjs/proto-signing";
import { SignerInfo } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { describe, expect, it } from "vitest";

import { deriveTxSigners } from "@src/pipeline/tx-signers";
import type { RpcEvent } from "@src/rpc/rpc-types";

describe(deriveTxSigners.name, () => {
  it("derives each signer's account from its public key with the sequence it signed at", () => {
    const pubkey = encodeSecp256k1Pubkey(compressedKey(1));

    const signers = deriveTxSigners([SignerInfo.fromPartial({ publicKey: encodePubkey(pubkey), sequence: 42n })], []);

    expect(signers).toEqual([{ address: pubkeyToAddress(pubkey, "akash"), sequence: "42" }]);
  });

  it("names a multisig signer by its own account and records its threshold and member accounts", () => {
    const members = [encodeSecp256k1Pubkey(compressedKey(1)), encodeSecp256k1Pubkey(compressedKey(2)), encodeSecp256k1Pubkey(compressedKey(3))];
    const multisig = createMultisigThresholdPubkey(members, 2);

    const signers = deriveTxSigners([SignerInfo.fromPartial({ publicKey: encodePubkey(multisig), sequence: 3n })], []);

    expect(signers).toEqual([
      {
        address: pubkeyToAddress(multisig, "akash"),
        sequence: "3",
        multisig: { threshold: 2, members: multisig.value.pubkeys.map(member => pubkeyToAddress(member, "akash")) }
      }
    ]);
    expect(signers[0].multisig?.members.toSorted()).toEqual(members.map(member => pubkeyToAddress(member, "akash")).toSorted());
  });

  it("leaves a multisig member key that is not secp256k1 out of the members", () => {
    const secp256k1Member = encodeSecp256k1Pubkey(compressedKey(1));
    const multisig = createMultisigThresholdPubkey([secp256k1Member, encodeEd25519Pubkey(new Uint8Array(32).fill(7))], 1);

    const [signer] = deriveTxSigners([SignerInfo.fromPartial({ publicKey: encodePubkey(multisig), sequence: 0n })], []);

    expect(signer.multisig).toEqual({ threshold: 1, members: [pubkeyToAddress(secp256k1Member, "akash")] });
  });

  it("records no multisig facts for a single-key signer", () => {
    const [signer] = deriveTxSigners([SignerInfo.fromPartial({ publicKey: encodePubkey(encodeSecp256k1Pubkey(compressedKey(1))), sequence: 1n })], []);

    expect(signer).not.toHaveProperty("multisig");
  });

  it("keeps a signer whose public key cannot be decoded, falling back to its account sequence event", () => {
    const undecodable = { typeUrl: "/cosmos.crypto.unknown.PubKey", value: new Uint8Array([1, 2, 3]) };

    const signers = deriveTxSigners([SignerInfo.fromPartial({ publicKey: undecodable, sequence: 4n })], [accountSequenceEvent("akash1unknown/4")]);

    expect(signers).toEqual([{ address: "akash1unknown", sequence: "4" }]);
  });

  it("falls back to the ante handler's account sequence event for a signer without a public key", () => {
    const signers = deriveTxSigners(
      [SignerInfo.fromPartial({ publicKey: encodePubkey(encodeSecp256k1Pubkey(compressedKey(1))), sequence: 1n }), SignerInfo.fromPartial({ sequence: 8n })],
      [accountSequenceEvent("akash1first/1"), accountSequenceEvent("akash1second/8")]
    );

    expect(signers[1]).toEqual({ address: "akash1second", sequence: "8" });
  });

  it("reads base64-encoded account sequence attributes from older nodes", () => {
    const event: RpcEvent = { type: "tx", attributes: [{ key: btoa("acc_seq"), value: btoa("akash1old/5") }] };

    const signers = deriveTxSigners([SignerInfo.fromPartial({ sequence: 5n })], [event]);

    expect(signers).toEqual([{ address: "akash1old", sequence: "5" }]);
  });

  it("keeps a signer with no public key and no account sequence event with a null address", () => {
    const signers = deriveTxSigners([SignerInfo.fromPartial({ sequence: 0n })], undefined);

    expect(signers).toEqual([{ address: null, sequence: "0" }]);
  });

  it("ignores attributes of the ante tx event other than the account sequence", () => {
    const event: RpcEvent = {
      type: "tx",
      attributes: [
        { key: "signature", value: "c2ln" },
        { key: "fee", value: "5000uakt" }
      ]
    };

    const signers = deriveTxSigners([SignerInfo.fromPartial({ sequence: 2n })], [event, accountSequenceEvent("akash1payer/2")]);

    expect(signers).toEqual([{ address: "akash1payer", sequence: "2" }]);
  });

  function accountSequenceEvent(value: string): RpcEvent {
    return { type: "tx", attributes: [{ key: "acc_seq", value }] };
  }

  function compressedKey(seed: number): Uint8Array {
    return new Uint8Array([0x02, ...new Array(32).fill(seed)]);
  }
});
