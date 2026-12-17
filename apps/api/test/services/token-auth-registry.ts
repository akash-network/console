import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Pinned so the suite always attacks the registry release Console runs, not whatever `registry:3` points at today. */
export const REGISTRY_IMAGE = "registry:3@sha256:478f5cb50b0be69cec368703677c25cfc92f69b47dc35ad0d79f797f461f00d2";
const REGISTRY_READY_TIMEOUT_MS = 60_000;
const OCI_MANIFEST = "application/vnd.oci.image.manifest.v1+json";
const OCI_CONFIG = "application/vnd.oci.image.config.v1+json";
const OCI_LAYER = "application/vnd.oci.image.layer.v1.tar+gzip";

export type BasicCredentials = { username: string; password: string };

export type TokenAuthRegistry = { url: string; host: string; stop: () => Promise<void> };

/** Starts a real registry in token auth mode that trusts only `rootCertificatePem`; it never calls the realm, which only its clients do. */
export async function startTokenAuthRegistry(input: {
  realm: string;
  service: string;
  issuer: string;
  rootCertificatePem: string;
}): Promise<TokenAuthRegistry> {
  const certificateDir = mkdtempSync(join(tmpdir(), "registry-token-bundle-"));
  writeFileSync(join(certificateDir, "bundle.pem"), input.rootCertificatePem);
  const name = `console-registry-isolation-${randomBytes(4).toString("hex")}`;

  await run("docker", [
    "run",
    "--detach",
    "--rm",
    "--name",
    name,
    "--publish",
    "127.0.0.1::5000",
    "--volume",
    `${certificateDir}:/certs:ro`,
    "--env",
    "REGISTRY_AUTH=token",
    "--env",
    `REGISTRY_AUTH_TOKEN_REALM=${input.realm}`,
    "--env",
    `REGISTRY_AUTH_TOKEN_SERVICE=${input.service}`,
    "--env",
    `REGISTRY_AUTH_TOKEN_ISSUER=${input.issuer}`,
    "--env",
    "REGISTRY_AUTH_TOKEN_ROOTCERTBUNDLE=/certs/bundle.pem",
    "--env",
    "REGISTRY_STORAGE_DELETE_ENABLED=true",
    REGISTRY_IMAGE
  ]);

  const stop = async () => {
    await run("docker", ["rm", "--force", name]).catch(() => undefined);
    rmSync(certificateDir, { recursive: true, force: true });
  };

  try {
    const { stdout } = await run("docker", ["port", name, "5000/tcp"]);
    const host = `127.0.0.1:${stdout.trim().split("\n")[0].split(":").pop()}`;
    await waitUntilAnswering(`http://${host}/v2/`);

    return { url: `http://${host}`, host, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function waitUntilAnswering(url: string): Promise<void> {
  const deadline = Date.now() + REGISTRY_READY_TIMEOUT_MS;

  while (Date.now() < deadline) {
    const status = await fetch(url).then(
      response => response.status,
      () => undefined
    );

    if (status === 401) return;

    await sleep(250);
  }

  throw new Error(`The registry at ${url} did not come up in time`);
}

export type Blob = { digest: string; bytes: Buffer };

export function blobOf(bytes: Buffer): Blob {
  return { digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, bytes };
}

export function randomImage() {
  const config = blobOf(Buffer.from(JSON.stringify({ architecture: "amd64", os: "linux", nonce: randomBytes(8).toString("hex") })));
  const layer = blobOf(randomBytes(512));
  const manifest = Buffer.from(
    JSON.stringify({
      schemaVersion: 2,
      mediaType: OCI_MANIFEST,
      config: { mediaType: OCI_CONFIG, digest: config.digest, size: config.bytes.length },
      layers: [{ mediaType: OCI_LAYER, digest: layer.digest, size: layer.bytes.length }]
    })
  );

  return { config, layer, manifest, manifestDigest: blobOf(manifest).digest };
}

export type RandomImage = ReturnType<typeof randomImage>;

/** Talks to the registry the way docker and the buildpacks lifecycle do: each 401 challenge is answered by swapping Basic credentials for a token at the realm it names. */
export function registryClient(registry: TokenAuthRegistry, credentials: BasicCredentials | undefined) {
  async function request(path: string, init: RequestInit = {}): Promise<Response> {
    const url = path.startsWith("http") ? path : `${registry.url}${path}`;
    const first = await fetch(url, init);

    if (first.status !== 401 || !credentials) return first;

    const challenge = parseBearerChallenge(first.headers.get("www-authenticate"));
    await first.body?.cancel();

    if (!challenge) return first;

    const token = await exchangeAtRealm(challenge, credentials);

    if (!token) return new Response(null, { status: 401 });

    return await fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
  }

  async function uploadBlob(repository: string, blob: Blob): Promise<number> {
    const started = await request(`/v2/${repository}/blobs/uploads/`, { method: "POST" });

    if (started.status !== 202) return started.status;

    const location = new URL(started.headers.get("location") ?? "", registry.url);
    location.searchParams.set("digest", blob.digest);
    const finished = await request(location.toString(), {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: new Uint8Array(blob.bytes)
    });

    return finished.status;
  }

  async function pushImage(repository: string, tag: string, image: RandomImage = randomImage()) {
    const configStatus = await uploadBlob(repository, image.config);
    const layerStatus = await uploadBlob(repository, image.layer);
    const manifest = await request(`/v2/${repository}/manifests/${tag}`, {
      method: "PUT",
      headers: { "Content-Type": OCI_MANIFEST },
      body: new Uint8Array(image.manifest)
    });

    return { image, statuses: [configStatus, layerStatus, manifest.status] };
  }

  async function pullManifest(repository: string, reference: string): Promise<Response> {
    return await request(`/v2/${repository}/manifests/${reference}`, { headers: { Accept: OCI_MANIFEST } });
  }

  async function headBlob(repository: string, digest: string): Promise<number> {
    return (await request(`/v2/${repository}/blobs/${digest}`, { method: "HEAD" })).status;
  }

  async function mountBlob(repository: string, digest: string, fromRepository: string): Promise<number> {
    const query = new URLSearchParams({ mount: digest, from: fromRepository });

    return (await request(`/v2/${repository}/blobs/uploads/?${query}`, { method: "POST" })).status;
  }

  return { request, uploadBlob, pushImage, pullManifest, headBlob, mountBlob };
}

type BearerChallenge = { realm: string; service: string; scope?: string };

function parseBearerChallenge(header: string | null): BearerChallenge | undefined {
  if (!header?.toLowerCase().startsWith("bearer ")) return undefined;

  const parameters = Object.fromEntries([...header.slice(7).matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));

  return parameters.realm ? { realm: parameters.realm, service: parameters.service, scope: parameters.scope } : undefined;
}

async function exchangeAtRealm({ realm, service, scope }: BearerChallenge, credentials: BasicCredentials): Promise<string | undefined> {
  const query = new URLSearchParams({ service });

  if (scope) query.append("scope", scope);

  const response = await fetch(`${realm}?${query}`, { headers: { Authorization: basicAuthorizationOf(credentials) } });

  if (response.status >= 400 && response.status < 500) return undefined;
  if (!response.ok) throw new Error(`The realm failed with status ${response.status}`);

  return ((await response.json()) as { token: string }).token;
}

export function basicAuthorizationOf({ username, password }: BasicCredentials): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
}
