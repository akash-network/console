import type { JwtTokenPayload } from "@akashnetwork/chain-sdk";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";
import type { Dispatcher } from "undici";
import { z } from "zod";

import { createKeyServiceDispatcher } from "@src/lib/key-service-dispatcher/key-service-dispatcher";
import type { UnsignedTransaction } from "@src/lib/key-service-wallet/key-service-wallet";
import { LoggerService } from "@src/providers/logging.provider";
import { AppConfigService } from "@src/services/app-config/app-config.service";

export type DerivedKeyRef = { derivationIndex: number; seedVersion: string };

export type ProviderTokenTerms = { leases: JwtTokenPayload["leases"]; ttl: number };

const COMPRESSED_PUBLIC_KEY_BYTES = 33;
const SIGNATURE_BYTES = 64;

/** Deriving a key and signing with it takes milliseconds, so a key service that needs longer than this is not answering. */
const KEY_SERVICE_TIMEOUT_MS = 5_000;

/** Refusals the caller of the signer can act on, which reach it with the key service's own wording. */
const REFUSALS_PASSED_ON: ReadonlySet<number> = new Set([403, 501, 503]);

const base64Of = (bytes: number) =>
  z
    .string()
    .transform(text => Uint8Array.from(Buffer.from(text, "base64")))
    .refine(decoded => decoded.length === bytes);

const PublicKeyResponseSchema = z.object({ data: z.object({ publicKey: base64Of(COMPRESSED_PUBLIC_KEY_BYTES) }) });
const SignatureResponseSchema = z.object({ data: z.object({ signature: base64Of(SIGNATURE_BYTES) }) });
const ProviderTokenResponseSchema = z.object({ data: z.object({ token: z.string().regex(/^[\w-]+\.[\w-]+\.[\w-]+$/) }) });
const RefusalSchema = z.object({ message: z.string() });

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

/** Node's global `fetch` typing omits the `dispatcher` option its implementation takes. */
type KeyServiceRequestInit = RequestInit & { dispatcher?: Dispatcher };

/** Asks the key service for what the signer used to derive from a seed of its own. */
@singleton()
export class DerivedKeyClientService {
  readonly #dispatcher: Dispatcher | undefined;

  constructor(
    @inject(AppConfigService) private readonly config: AppConfigService,
    @inject(LoggerService) private readonly logger: LoggerService
  ) {
    this.logger.setContext(DerivedKeyClientService.name);
    this.#dispatcher = createKeyServiceDispatcher({
      caFile: config.get("DERIVED_KEY_SERVICE_CA_FILE"),
      clientCertFile: config.get("DERIVED_KEY_SERVICE_CLIENT_CERT_FILE"),
      clientKeyFile: config.get("DERIVED_KEY_SERVICE_CLIENT_KEY_FILE")
    });
  }

  async getCompressedPublicKey(key: DerivedKeyRef): Promise<Uint8Array> {
    const { data } = PublicKeyResponseSchema.parse(await this.#post("/v1/keys/derived/public-key", key));

    return data.publicKey;
  }

  async signSha256Digest(key: DerivedKeyRef, digest: Uint8Array): Promise<Uint8Array> {
    const { data } = SignatureResponseSchema.parse(await this.#post("/v1/keys/derived/signature", { ...key, digest: toBase64(digest) }));

    return data.signature;
  }

  /** Answered only by a key service that checks transactions, which signs this one if its policy allows it. */
  async signTransaction(key: DerivedKeyRef, { chainId, accountNumber, bodyBytes, authInfoBytes }: UnsignedTransaction): Promise<Uint8Array> {
    const transaction = { chainId, accountNumber, bodyBytes: toBase64(bodyBytes), authInfoBytes: toBase64(authInfoBytes) };
    const { data } = SignatureResponseSchema.parse(await this.#post("/v1/tx/derived/sign", { ...key, ...transaction }));

    return data.signature;
  }

  /** Answered only by a key service that checks transactions, which writes and signs the token itself. */
  async issueProviderToken(key: DerivedKeyRef, { leases, ttl }: ProviderTokenTerms): Promise<string> {
    const { data } = ProviderTokenResponseSchema.parse(await this.#post("/v1/provider-tokens", { ...key, leases, ttl }));

    return data.token;
  }

  async #post(path: string, data: Record<string, unknown>): Promise<unknown> {
    const response = await fetch(new URL(path, this.#require("DERIVED_KEY_SERVICE_URL")), {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": this.#require("DERIVED_KEY_SERVICE_API_KEY") },
      body: JSON.stringify({ data }),
      signal: AbortSignal.timeout(KEY_SERVICE_TIMEOUT_MS),
      dispatcher: this.#dispatcher
    } as KeyServiceRequestInit).catch(error => {
      this.logger.error({ event: "KEY_SERVICE_UNREACHABLE", path, error });
      throw createError(503, "The key service that signs for user wallets could not be reached");
    });

    if (response.ok) return await response.json();

    const refusal = RefusalSchema.safeParse(await response.json().catch(() => undefined));

    if (REFUSALS_PASSED_ON.has(response.status) && refusal.success) throw createError(response.status, refusal.data.message);

    this.logger.error({ event: "KEY_SERVICE_REFUSED", path, status: response.status });
    throw createError(502, `The key service that signs for user wallets answered ${response.status}`);
  }

  #require(setting: "DERIVED_KEY_SERVICE_URL" | "DERIVED_KEY_SERVICE_API_KEY"): string {
    const value = this.config.get(setting);

    if (!value) throw new Error(`${setting} is required to ask a key service for user wallet keys`);

    return value;
  }
}
