import { SignJWT } from "jose";
import { createPrivateKey, type KeyObject, randomUUID, X509Certificate } from "node:crypto";

import type { RegistryAccess } from "./registry-scope";

export type RegistryTokenSettings = {
  privateKey: string;
  /** The PEM certificate of `privateKey` first, then any intermediates up to a certificate in the registry's `rootcertbundle`. */
  certificate: string;
  issuer: string;
  service: string;
};

export type SignedRegistryToken = { token: string; expiresIn: number; issuedAt: Date };

const CERTIFICATE_PEM = /-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g;

/** Signs the bearer tokens a registry in `auth.token` mode accepts, which it trusts through the `x5c` chain each token carries. */
export class RegistryTokenSigner {
  readonly #privateKey: KeyObject;
  readonly #certificateChain: string[];
  readonly #issuer: string;
  readonly #service: string;

  constructor(settings: RegistryTokenSettings) {
    const privateKey = createPrivateKey(unescapeNewlines(settings.privateKey));
    const certificates = (unescapeNewlines(settings.certificate).match(CERTIFICATE_PEM) ?? []).map(pem => new X509Certificate(pem));

    if (privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error("The registry token key must be a P-256 key");
    if (!certificates[0]?.checkPrivateKey(privateKey)) throw new Error("The registry token certificate does not belong to the registry token key");

    this.#privateKey = privateKey;
    this.#certificateChain = certificates.map(certificate => certificate.raw.toString("base64"));
    this.#issuer = settings.issuer;
    this.#service = settings.service;
  }

  async sign({
    subject,
    access,
    ttlSeconds,
    now
  }: {
    subject: string;
    access: RegistryAccess[];
    ttlSeconds: number;
    now: number;
  }): Promise<SignedRegistryToken> {
    const issuedAt = Math.floor(now / 1000);
    const token = await new SignJWT({ access })
      .setProtectedHeader({ alg: "ES256", typ: "JWT", x5c: this.#certificateChain })
      .setIssuer(this.#issuer)
      .setSubject(subject)
      .setAudience(this.#service)
      .setIssuedAt(issuedAt)
      .setNotBefore(issuedAt)
      .setExpirationTime(issuedAt + ttlSeconds)
      .setJti(randomUUID())
      .sign(this.#privateKey);

    return { token, expiresIn: ttlSeconds, issuedAt: new Date(issuedAt * 1000) };
  }
}

function unescapeNewlines(pem: string): string {
  return pem.replace(/\\n/g, "\n");
}
