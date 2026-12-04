import { inject, singleton } from "tsyringe";

import type {
  DerivedPublicKeyRequestInput,
  DerivedPublicKeyResponseOutput,
  DerivedSignatureRequestInput,
  DerivedSignatureResponseOutput
} from "@src/http-schemas/key.schema";
import { DerivedKeyService } from "@src/services/derived-key/derived-key.service";

@singleton()
export class DerivedKeyController {
  constructor(@inject(DerivedKeyService) private readonly derivedKeyService: DerivedKeyService) {}

  async getPublicKey({ data }: DerivedPublicKeyRequestInput): Promise<DerivedPublicKeyResponseOutput> {
    const publicKey = await this.derivedKeyService.getCompressedPublicKey(data);

    return { data: { publicKey: Buffer.from(publicKey).toString("base64") } };
  }

  async sign({ data: { digest, ...key } }: DerivedSignatureRequestInput): Promise<DerivedSignatureResponseOutput> {
    const signature = await this.derivedKeyService.signSha256Digest(key, Buffer.from(digest, "base64"));

    return { data: { signature: Buffer.from(signature).toString("base64") } };
  }
}
