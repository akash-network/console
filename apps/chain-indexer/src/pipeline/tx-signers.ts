import type { Pubkey } from "@cosmjs/amino";
import { isMultisigThresholdPubkey, isSecp256k1Pubkey, pubkeyToAddress } from "@cosmjs/amino";
import { decodePubkey } from "@cosmjs/proto-signing";
import type { SignerInfo } from "cosmjs-types/cosmos/tx/v1beta1/tx";

import { AKASH_ADDRESS_PREFIX } from "@src/genesis/genesis-address";
import { stripNulCharacters } from "@src/lib/strip-nul-characters";
import { decodeIfBase64 } from "@src/pipeline/decode-if-base64";
import type { RpcEvent } from "@src/rpc/rpc-types";

export interface TxMultisig {
  threshold: number;
  members: string[];
}

export interface TxSigner {
  address: string | null;
  sequence: string;
  multisig?: TxMultisig;
}

const ANTE_TX_EVENT = "tx";
const ACCOUNT_SEQUENCE_ATTRIBUTE = "acc_seq";

/**
 * The accounts that signed a transaction, in signer order, each with the sequence it signed at. The address comes from the
 * signer's public key (a multisig's own account, with its threshold and member accounts alongside); a signer that omitted
 * its key, which the chain allows once the key is on record, falls back to the ante handler's `acc_seq` event at the same position.
 */
export function deriveTxSigners(signerInfos: readonly SignerInfo[], txEvents: readonly RpcEvent[] | undefined): TxSigner[] {
  const accountSequenceAddresses = readAccountSequenceAddresses(txEvents ?? []);
  return signerInfos.map((signerInfo, index) => {
    const publicKey = decodePublicKey(signerInfo);
    const multisig = publicKey ? multisigOf(publicKey) : null;
    return {
      address: (publicKey ? addressOf(publicKey) : null) ?? accountSequenceAddresses[index] ?? null,
      sequence: signerInfo.sequence.toString(),
      ...(multisig ? { multisig } : {})
    };
  });
}

function decodePublicKey(signerInfo: SignerInfo): Pubkey | null {
  if (!signerInfo.publicKey) {
    return null;
  }
  try {
    return decodePubkey(signerInfo.publicKey);
  } catch {
    return null;
  }
}

function addressOf(publicKey: Pubkey): string | null {
  try {
    return pubkeyToAddress(publicKey, AKASH_ADDRESS_PREFIX);
  } catch {
    return null;
  }
}

/** Only secp256k1 member keys have an account address here, so a member key of any other type is left out. */
function multisigOf(publicKey: Pubkey): TxMultisig | null {
  if (!isMultisigThresholdPubkey(publicKey)) {
    return null;
  }
  return {
    threshold: Number(publicKey.value.threshold),
    members: publicKey.value.pubkeys.filter(isSecp256k1Pubkey).map(member => pubkeyToAddress(member, AKASH_ADDRESS_PREFIX))
  };
}

function readAccountSequenceAddresses(txEvents: readonly RpcEvent[]): string[] {
  return txEvents
    .filter(event => event.type === ANTE_TX_EVENT)
    .flatMap(event => event.attributes)
    .filter(attribute => decodeIfBase64(attribute.key) === ACCOUNT_SEQUENCE_ATTRIBUTE && attribute.value)
    .map(attribute => {
      const accountSequence = decodeIfBase64(attribute.value as string);
      return stripNulCharacters(accountSequence.slice(0, accountSequence.lastIndexOf("/")));
    });
}
