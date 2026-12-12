import { faker } from "@faker-js/faker";
import { describe, expect, it } from "vitest";

import { envSchema } from "./env.config";

const KEY_VERSION = "projects/console/locations/global/keyRings/tx-signer/cryptoKeys/funding/cryptoKeyVersions/1";
const OTHER_KEY_VERSION = "projects/console/locations/us-east1/keyRings/tx-signer/cryptoKeys/standby/cryptoKeyVersions/12";
const SEED_KEY = "projects/console/locations/global/keyRings/tx-signer/cryptoKeys/derivation-seed";
const CIPHERTEXT = "CiQAq1Zx+abc/DEF0123456789==";
const OTHER_CIPHERTEXT = "CiQBzzzz+xyz/UVW9876543210";
const AUDIENCE = "//iam.googleapis.com/projects/1234/locations/global/workloadIdentityPools/console/providers/cluster";

const KEY_SERVICE_URL = "http://tx-signer-key-service.custody.svc:3091";
const KEY_SERVICE_API_KEY = "key-service-api-key-0000000000000000";
const HTTPS_KEY_SERVICE_URL = "https://signer.custody.example:443";
const CA_FILE = "/var/run/secrets/key-service-tls/ca.crt";
const CLIENT_PAIR = {
  DERIVED_KEY_SERVICE_CLIENT_CERT_FILE: "/var/run/secrets/key-service-tls/tls.crt",
  DERIVED_KEY_SERVICE_CLIENT_KEY_FILE: "/var/run/secrets/key-service-tls/tls.key"
};

describe("envSchema", () => {
  it("accepts the shipped defaults", () => {
    const result = envSchema.safeParse(setup());

    expect(result.success).toBe(true);
  });

  it("rejects an rpc request timeout that outlives the tx window it carries", () => {
    const result = envSchema.safeParse(setup({ RPC_REQUEST_TIMEOUT_MS: 30_000, UNORDERED_TX_TTL_MS: 30_000 }));

    expect(result.success).toBe(false);
    expect(result.error!.issues).toContainEqual(expect.objectContaining({ path: ["RPC_REQUEST_TIMEOUT_MS"] }));
  });

  it("rejects a signing deadline that cannot fit one whole attempt", () => {
    const result = envSchema.safeParse(setup({ SIGN_AND_BROADCAST_DEADLINE_MS: 40_000 }));

    expect(result.success).toBe(false);
    expect(result.error!.issues).toContainEqual(expect.objectContaining({ path: ["SIGN_AND_BROADCAST_DEADLINE_MS"] }));
  });

  describe("FUNDING_WALLET_KMS_KEY_VERSIONS", () => {
    it("names no key by default", () => {
      expect(envSchema.parse(setup()).FUNDING_WALLET_KMS_KEY_VERSIONS).toEqual([]);
    });

    it("splits the listed key versions and drops the blanks around them", () => {
      const env = envSchema.parse(
        setup({ FUNDING_WALLET_KMS_KEY_VERSIONS: ` ${KEY_VERSION} ,, ${OTHER_KEY_VERSION} `, GCP_WORKLOAD_IDENTITY_AUDIENCE: AUDIENCE })
      );

      expect(env.FUNDING_WALLET_KMS_KEY_VERSIONS).toEqual([KEY_VERSION, OTHER_KEY_VERSION]);
    });

    it.each([
      ["a key without a version", KEY_VERSION.replace("/cryptoKeyVersions/1", "")],
      ["a version that is not a number", KEY_VERSION.replace(/1$/, "latest")],
      ["text before the resource name", `x${KEY_VERSION}`],
      ["text after the resource name", `${KEY_VERSION}/x`],
      ["a valid name next to an invalid one", `${KEY_VERSION},not-a-key`]
    ])("rejects %s", (_case, value) => {
      const result = envSchema.safeParse(setup({ FUNDING_WALLET_KMS_KEY_VERSIONS: value, GCP_WORKLOAD_IDENTITY_AUDIENCE: AUDIENCE }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(
        expect.objectContaining({ path: ["FUNDING_WALLET_KMS_KEY_VERSIONS"], message: expect.stringContaining("cryptoKeyVersions/1") })
      );
    });

    it("rejects a key when no workload identity is configured to reach it", () => {
      const result = envSchema.safeParse(setup({ FUNDING_WALLET_KMS_KEY_VERSIONS: KEY_VERSION }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(
        expect.objectContaining({ path: ["GCP_WORKLOAD_IDENTITY_AUDIENCE"], message: expect.stringContaining("is required when") })
      );
    });
  });

  describe("GCP_WORKLOAD_IDENTITY_AUDIENCE", () => {
    it("is not required while no key is named", () => {
      expect(envSchema.parse(setup()).GCP_WORKLOAD_IDENTITY_AUDIENCE).toBeUndefined();
    });

    it.each([
      ["a project id instead of a project number", AUDIENCE.replace("/projects/1234/", "/projects/console/")],
      ["a pool without a provider", AUDIENCE.replace("/providers/cluster", "")],
      ["text before the audience", `https:${AUDIENCE}`],
      ["text after the audience", `${AUDIENCE}/x`]
    ])("rejects %s", (_case, value) => {
      const result = envSchema.safeParse(setup({ GCP_WORKLOAD_IDENTITY_AUDIENCE: value }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(
        expect.objectContaining({ path: ["GCP_WORKLOAD_IDENTITY_AUDIENCE"], message: expect.stringContaining("must look like") })
      );
    });
  });

  describe("derivation seeds", () => {
    it("holds no encrypted seed by default and takes the readable current one", () => {
      const env = envSchema.parse(setup());

      expect(env.DERIVATION_WALLET_SEEDS_ENCRYPTED).toEqual({});
      expect(env.DERIVATION_SEED_KMS_KEY).toBeUndefined();
    });

    it("reads the encrypted seeds by version, dropping the blanks around them", () => {
      const env = envSchema.parse(encryptedSetup({ DERIVATION_WALLET_SEEDS_ENCRYPTED: ` v2:${CIPHERTEXT} ,, v3:${OTHER_CIPHERTEXT} ` }));

      expect(env.DERIVATION_WALLET_SEEDS_ENCRYPTED).toEqual({ v2: CIPHERTEXT, v3: OTHER_CIPHERTEXT });
    });

    it("accepts a signer whose current seed exists only encrypted", () => {
      const result = envSchema.safeParse(encryptedSetup({ DERIVATION_WALLET_SEEDS_ENCRYPTED: `v2:${CIPHERTEXT}` }));

      expect(result.success).toBe(true);
    });

    it("accepts an added encrypted seed next to the readable current one", () => {
      const result = envSchema.safeParse(
        encryptedSetup({ DERIVATION_WALLET_MNEMONIC_V2: faker.lorem.words(12), DERIVATION_WALLET_SEEDS_ENCRYPTED: `v3:${CIPHERTEXT}` })
      );

      expect(result.success).toBe(true);
    });

    it.each([
      ["ends on a whole group", "CiQAq1Zx"],
      ["ends on two characters and their padding", "CiQAq1ZxAB=="],
      ["ends on two characters without padding", "CiQAq1ZxAB"],
      ["ends on three characters and their padding", "CiQAq1ZxABC="],
      ["ends on three characters without padding", "CiQAq1ZxABC"]
    ])("accepts a ciphertext that %s", (_case, ciphertext) => {
      const env = envSchema.parse(encryptedSetup({ DERIVATION_WALLET_SEEDS_ENCRYPTED: `v2:${ciphertext}` }));

      expect(env.DERIVATION_WALLET_SEEDS_ENCRYPTED).toEqual({ v2: ciphertext });
    });

    it.each([
      ["a pair without a version", `:${CIPHERTEXT}`],
      ["a pair without a ciphertext", "v3:"],
      ["a version alone", "v3"],
      ["a version numbered zero", `v0:${CIPHERTEXT}`],
      ["a version with text before it", `xv3:${CIPHERTEXT}`],
      ["a ciphertext that is not base64", "v3:not base64!"],
      ["a ciphertext with text after its padding", `v3:${CIPHERTEXT}x`],
      ["a ciphertext too short to hold a byte", "v3:A"],
      ["a ciphertext shorter than one group", "v3:AB=="],
      ["a ciphertext cut one character into a group", "v3:CiQAq1ZxA"],
      ["a ciphertext padded after a whole group", "v3:CiQAq1Zx=="],
      ["a ciphertext with one padding sign where two belong", "v3:CiQAq1ZxAB="],
      ["a ciphertext with two padding signs where one belongs", "v3:CiQAq1ZxABC=="],
      ["a pair with a third part", `v3:${CIPHERTEXT}:${CIPHERTEXT}`],
      ["a valid pair next to an invalid one", `v2:${CIPHERTEXT},v3`]
    ])("rejects %s", (_case, value) => {
      const result = envSchema.safeParse(encryptedSetup({ DERIVATION_WALLET_SEEDS_ENCRYPTED: value }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(
        expect.objectContaining({ path: ["DERIVATION_WALLET_SEEDS_ENCRYPTED"], message: expect.stringContaining("must list pairs like") })
      );
    });

    it("rejects a seed version listed twice", () => {
      const result = envSchema.safeParse(encryptedSetup({ DERIVATION_WALLET_SEEDS_ENCRYPTED: `v2:${CIPHERTEXT},v2:${OTHER_CIPHERTEXT}` }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(
        expect.objectContaining({ path: ["DERIVATION_WALLET_SEEDS_ENCRYPTED"], message: expect.stringContaining("each seed version once") })
      );
    });

    it("rejects encrypted seeds without the key that decrypts them", () => {
      const result = envSchema.safeParse(encryptedSetup({ DERIVATION_WALLET_SEEDS_ENCRYPTED: `v2:${CIPHERTEXT}`, DERIVATION_SEED_KMS_KEY: undefined }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(
        expect.objectContaining({ path: ["DERIVATION_SEED_KMS_KEY"], message: expect.stringContaining("is required when") })
      );
    });

    it("rejects encrypted seeds without a workload identity to reach the key with", () => {
      const result = envSchema.safeParse(encryptedSetup({ DERIVATION_WALLET_SEEDS_ENCRYPTED: `v2:${CIPHERTEXT}`, GCP_WORKLOAD_IDENTITY_AUDIENCE: undefined }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(
        expect.objectContaining({
          path: ["GCP_WORKLOAD_IDENTITY_AUDIENCE"],
          message: expect.stringContaining("DERIVATION_WALLET_SEEDS_ENCRYPTED holds a seed")
        })
      );
    });

    it("asks for neither the key nor a workload identity while no seed is encrypted", () => {
      const result = envSchema.safeParse(setup());

      expect(result.success).toBe(true);
    });

    it.each([
      ["current", { DERIVATION_WALLET_MNEMONIC_V2: faker.lorem.words(12), DERIVATION_WALLET_SEEDS_ENCRYPTED: `v2:${CIPHERTEXT}` }, "v2"],
      [
        "first-generation",
        { DERIVATION_WALLET_MNEMONIC_V1: faker.lorem.words(12), DERIVATION_WALLET_SEEDS_ENCRYPTED: `v1:${CIPHERTEXT},v2:${CIPHERTEXT}` },
        "v1"
      ]
    ])("rejects a %s seed given both readable and encrypted", (_case, overrides, version) => {
      const result = envSchema.safeParse(encryptedSetup(overrides));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(
        expect.objectContaining({
          path: ["DERIVATION_WALLET_SEEDS_ENCRYPTED"],
          message: `Derivation seed ${version} is given both readable and encrypted, and only one of them can be the seed`
        })
      );
    });

    it("rejects a signer with no current seed, readable or encrypted", () => {
      const result = envSchema.safeParse(encryptedSetup({ DERIVATION_WALLET_SEEDS_ENCRYPTED: `v3:${CIPHERTEXT}` }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(
        expect.objectContaining({ path: ["DERIVATION_WALLET_SEEDS_ENCRYPTED"], message: expect.stringContaining("Derivation seed v2 is required") })
      );
    });

    it.each([
      ["a key version instead of a key", `${SEED_KEY}/cryptoKeyVersions/1`],
      ["a key ring without a key", SEED_KEY.replace("/cryptoKeys/derivation-seed", "")],
      ["text before the resource name", `x${SEED_KEY}`]
    ])("rejects %s as the seed key", (_case, value) => {
      const result = envSchema.safeParse(encryptedSetup({ DERIVATION_WALLET_SEEDS_ENCRYPTED: `v2:${CIPHERTEXT}`, DERIVATION_SEED_KMS_KEY: value }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(
        expect.objectContaining({ path: ["DERIVATION_SEED_KMS_KEY"], message: expect.stringContaining("must look like") })
      );
    });

    function encryptedSetup(overrides: Record<string, unknown> = {}) {
      return setup({ DERIVATION_WALLET_MNEMONIC_V2: undefined, DERIVATION_SEED_KMS_KEY: SEED_KEY, GCP_WORKLOAD_IDENTITY_AUDIENCE: AUDIENCE, ...overrides });
    }
  });

  describe("funding controls database", () => {
    it("leaves the funding controls off for a signer given no database", () => {
      expect(envSchema.parse(setup()).FUNDING_CONTROLS_POSTGRES_URL).toBeUndefined();
    });

    it("reads the database the funding controls live in, with five connections unless told otherwise", () => {
      const env = envSchema.parse(setup({ FUNDING_CONTROLS_POSTGRES_URL: "postgres://signer@db.internal:5432/signer_controls" }));

      expect(env.FUNDING_CONTROLS_POSTGRES_URL).toBe("postgres://signer@db.internal:5432/signer_controls");
      expect(env.FUNDING_CONTROLS_POSTGRES_MAX_CONNECTIONS).toBe(5);
    });

    it.each(["", "   "])("leaves the funding controls off for a database given as %j, as a chart writes a setting it leaves off", url => {
      expect(envSchema.parse(setup({ FUNDING_CONTROLS_POSTGRES_URL: url })).FUNDING_CONTROLS_POSTGRES_URL).toBeUndefined();
    });

    it("reads a database spread over several hosts", () => {
      const url = "postgres://signer@db-1.internal:5432,db-2.internal:5432/signer_controls";

      expect(envSchema.parse(setup({ FUNDING_CONTROLS_POSTGRES_URL: url })).FUNDING_CONTROLS_POSTGRES_URL).toBe(url);
    });

    it.each(["", "  "])("allows five connections for a limit given as %j", limit => {
      expect(envSchema.parse(setup({ FUNDING_CONTROLS_POSTGRES_MAX_CONNECTIONS: limit })).FUNDING_CONTROLS_POSTGRES_MAX_CONNECTIONS).toBe(5);
    });

    it("reads a connection limit given as text", () => {
      expect(envSchema.parse(setup({ FUNDING_CONTROLS_POSTGRES_MAX_CONNECTIONS: "2" })).FUNDING_CONTROLS_POSTGRES_MAX_CONNECTIONS).toBe(2);
    });

    it.each([
      ["a database that is not text", { FUNDING_CONTROLS_POSTGRES_URL: 5432 }, "FUNDING_CONTROLS_POSTGRES_URL"],
      ["a connection limit that is no number", { FUNDING_CONTROLS_POSTGRES_MAX_CONNECTIONS: "many" }, "FUNDING_CONTROLS_POSTGRES_MAX_CONNECTIONS"],
      ["no connection at all", { FUNDING_CONTROLS_POSTGRES_MAX_CONNECTIONS: "0" }, "FUNDING_CONTROLS_POSTGRES_MAX_CONNECTIONS"],
      ["a fraction of a connection", { FUNDING_CONTROLS_POSTGRES_MAX_CONNECTIONS: "1.5" }, "FUNDING_CONTROLS_POSTGRES_MAX_CONNECTIONS"]
    ])("rejects %s", (_case, overrides, path) => {
      const result = envSchema.safeParse(setup(overrides));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(expect.objectContaining({ path: [path] }));
    });
  });

  describe("signed transaction record", () => {
    it.each([undefined, "", "  "])("remembers a signed transaction for thirty days when the setting is given as %j", days => {
      expect(envSchema.parse(setup({ SIGNED_TRANSACTION_RETENTION_DAYS: days })).SIGNED_TRANSACTION_RETENTION_DAYS).toBe(30);
    });

    it("reads a number of days given as text", () => {
      expect(envSchema.parse(setup({ SIGNED_TRANSACTION_RETENTION_DAYS: "7" })).SIGNED_TRANSACTION_RETENTION_DAYS).toBe(7);
    });

    it.each(["0", "-3", "1.5", "a month"])("rejects %j as the days a signed transaction is remembered", days => {
      const result = envSchema.safeParse(setup({ SIGNED_TRANSACTION_RETENTION_DAYS: days }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(expect.objectContaining({ path: ["SIGNED_TRANSACTION_RETENTION_DAYS"] }));
    });
  });

  describe("SIGNER_ROLE", () => {
    it("is a signer unless told otherwise", () => {
      expect(envSchema.parse(setup()).SIGNER_ROLE).toBe("signer");
    });

    it("rejects a role that is neither a signer nor a key service", () => {
      const result = envSchema.safeParse(setup({ SIGNER_ROLE: "both" }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(expect.objectContaining({ path: ["SIGNER_ROLE"] }));
    });

    it.each(["FUNDING_WALLET_MNEMONIC_V2", "RPC_NODE_ENDPOINT"])("rejects a signer without %s", setting => {
      const result = envSchema.safeParse(setup({ [setting]: undefined }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toEqual([expect.objectContaining({ path: [setting], message: "Required" })]);
    });

    it("accepts a key service given the derivation seed and nothing to sign transactions with", () => {
      const env = envSchema.parse(setupKeyService());

      expect(env.SIGNER_ROLE).toBe("key-service");
      expect(env.FUNDING_WALLET_MNEMONIC_V2).toBeUndefined();
      expect(env.RPC_NODE_ENDPOINT).toBeUndefined();
    });

    it("accepts a key service whose only seed is encrypted", () => {
      const result = envSchema.safeParse(
        setupKeyService({
          DERIVATION_WALLET_MNEMONIC_V2: undefined,
          DERIVATION_WALLET_SEEDS_ENCRYPTED: `v2:${CIPHERTEXT}`,
          DERIVATION_SEED_KMS_KEY: SEED_KEY,
          GCP_WORKLOAD_IDENTITY_AUDIENCE: AUDIENCE
        })
      );

      expect(result.success).toBe(true);
    });

    it("rejects a key service given the seed phrase of a funding wallet", () => {
      const result = envSchema.safeParse(setupKeyService({ FUNDING_WALLET_MNEMONIC_V2: faker.lorem.words(12) }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toEqual([
        expect.objectContaining({
          path: ["FUNDING_WALLET_MNEMONIC_V2"],
          message: "A key service holds derivation seeds only, so it is given no funding wallet"
        })
      ]);
    });

    it("rejects a key service given the key of a funding wallet", () => {
      const result = envSchema.safeParse(setupKeyService({ FUNDING_WALLET_KMS_KEY_VERSIONS: KEY_VERSION, GCP_WORKLOAD_IDENTITY_AUDIENCE: AUDIENCE }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toEqual([
        expect.objectContaining({
          path: ["FUNDING_WALLET_KMS_KEY_VERSIONS"],
          message: "A key service holds derivation seeds only, so it is given no funding wallet"
        })
      ]);
    });

    it("rejects a key service with no current seed, as it does a signer", () => {
      const result = envSchema.safeParse(setupKeyService({ DERIVATION_WALLET_MNEMONIC_V2: undefined }));

      expect(result.success).toBe(false);
    });

    function setupKeyService(overrides: Record<string, unknown> = {}) {
      return {
        SIGNER_ROLE: "key-service",
        ACCESS_API_KEY: faker.string.alphanumeric(32),
        DERIVATION_WALLET_MNEMONIC_V2: faker.lorem.words(12),
        ...overrides
      };
    }
  });

  describe("key service", () => {
    it("points a signer at no key service by default", () => {
      const env = envSchema.parse(setup());

      expect(env.DERIVED_KEY_SERVICE_URL).toBeUndefined();
      expect(env.DERIVED_KEY_SERVICE_API_KEY).toBeUndefined();
    });

    it("accepts a signer pointed at a key service that holds no derivation seed of its own", () => {
      const env = envSchema.parse(setupPointedAtKeyService());

      expect(env).toMatchObject({ DERIVED_KEY_SERVICE_URL: KEY_SERVICE_URL, DERIVED_KEY_SERVICE_API_KEY: KEY_SERVICE_API_KEY });
      expect(env.DERIVATION_WALLET_SEEDS_ENCRYPTED).toEqual({});
    });

    it.each(["", "  "])("reads a key service given as %j as none, as a chart writes a setting it leaves off", blank => {
      const env = envSchema.parse(setup({ DERIVED_KEY_SERVICE_URL: blank, DERIVED_KEY_SERVICE_API_KEY: blank }));

      expect(env.DERIVED_KEY_SERVICE_URL).toBeUndefined();
      expect(env.DERIVED_KEY_SERVICE_API_KEY).toBeUndefined();
    });

    it.each([
      ["DERIVED_KEY_SERVICE_API_KEY", { DERIVED_KEY_SERVICE_API_KEY: undefined }],
      ["DERIVED_KEY_SERVICE_URL", { DERIVED_KEY_SERVICE_URL: undefined }]
    ])("rejects a key service given without %s", (missing, overrides) => {
      const result = envSchema.safeParse(setupPointedAtKeyService(overrides));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(
        expect.objectContaining({ path: [missing], message: "DERIVED_KEY_SERVICE_URL and DERIVED_KEY_SERVICE_API_KEY are given together or not at all" })
      );
    });

    it.each([
      ["a readable current seed", { DERIVATION_WALLET_MNEMONIC_V2: faker.lorem.words(12) }, "DERIVATION_WALLET_MNEMONIC_V2"],
      ["a readable first-generation seed", { DERIVATION_WALLET_MNEMONIC_V1: faker.lorem.words(12) }, "DERIVATION_WALLET_MNEMONIC_V1"],
      [
        "an encrypted seed",
        { DERIVATION_WALLET_SEEDS_ENCRYPTED: `v3:${CIPHERTEXT}`, GCP_WORKLOAD_IDENTITY_AUDIENCE: AUDIENCE },
        "DERIVATION_WALLET_SEEDS_ENCRYPTED"
      ],
      ["the key that decrypts seeds", { DERIVATION_SEED_KMS_KEY: SEED_KEY }, "DERIVATION_SEED_KMS_KEY"]
    ])("rejects a signer pointed at a key service that is also given %s", (_case, overrides, setting) => {
      const result = envSchema.safeParse(setupPointedAtKeyService(overrides));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(
        expect.objectContaining({
          path: [setting],
          message: "A signer pointed at a key service holds no derivation seed, so the seed stays with the key service alone"
        })
      );
    });

    it("names only the seed settings that were given", () => {
      const result = envSchema.safeParse(setupPointedAtKeyService({ DERIVATION_WALLET_MNEMONIC_V2: faker.lorem.words(12) }));

      expect(result.error!.issues).toEqual([expect.objectContaining({ path: ["DERIVATION_WALLET_MNEMONIC_V2"] })]);
    });

    it("rejects a key service pointed at another key service", () => {
      const result = envSchema.safeParse({
        SIGNER_ROLE: "key-service",
        ACCESS_API_KEY: faker.string.alphanumeric(32),
        DERIVED_KEY_SERVICE_URL: KEY_SERVICE_URL,
        DERIVED_KEY_SERVICE_API_KEY: KEY_SERVICE_API_KEY
      });

      expect(result.success).toBe(false);
      expect(result.error!.issues).toEqual([
        expect.objectContaining({
          path: ["DERIVED_KEY_SERVICE_URL"],
          message: "A key service holds the derivation seeds itself, so it is pointed at no other key service"
        })
      ]);
    });

    it.each(["http://tx-signer-key-service:3091", "https://keys.internal.example/", "http://10.0.0.12:3091"])("accepts a key service at %s", url => {
      expect(envSchema.parse(setupPointedAtKeyService({ DERIVED_KEY_SERVICE_URL: url })).DERIVED_KEY_SERVICE_URL).toBe(url);
    });

    it.each([
      ["a host and port with no scheme", "tx-signer-key-service:3091"],
      ["another scheme", "ftp://tx-signer-key-service:3091"],
      ["a path, which requests would drop", "http://tx-signer-key-service:3091/keys"],
      ["text before the address", "see http://tx-signer-key-service:3091"]
    ])("rejects a key service address with %s", (_case, url) => {
      const result = envSchema.safeParse(setupPointedAtKeyService({ DERIVED_KEY_SERVICE_URL: url }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(
        expect.objectContaining({ path: ["DERIVED_KEY_SERVICE_URL"], message: "DERIVED_KEY_SERVICE_URL must look like http://host:port, with no path" })
      );
    });

    it("rejects a key service api key shorter than the key service accepts for itself", () => {
      const result = envSchema.safeParse(setupPointedAtKeyService({ DERIVED_KEY_SERVICE_API_KEY: faker.string.alphanumeric(31) }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(expect.objectContaining({ path: ["DERIVED_KEY_SERVICE_API_KEY"] }));
    });

    it("asks the key service for digest signatures unless told it checks transactions", () => {
      expect(envSchema.parse(setup()).DERIVED_KEY_SERVICE_CHECKS_TRANSACTIONS).toBe(false);
      expect(envSchema.parse(setupPointedAtKeyService()).DERIVED_KEY_SERVICE_CHECKS_TRANSACTIONS).toBe(false);
    });

    it.each(["", "  ", "false"])("reads a key service said to check transactions as %j as one that does not", value => {
      expect(envSchema.parse(setupPointedAtKeyService({ DERIVED_KEY_SERVICE_CHECKS_TRANSACTIONS: value })).DERIVED_KEY_SERVICE_CHECKS_TRANSACTIONS).toBe(false);
    });

    it("accepts a signer pointed at a key service that checks transactions", () => {
      const env = envSchema.parse(setupPointedAtKeyService({ DERIVED_KEY_SERVICE_CHECKS_TRANSACTIONS: "true" }));

      expect(env.DERIVED_KEY_SERVICE_CHECKS_TRANSACTIONS).toBe(true);
    });

    it.each(["yes", "1", "TRUE"])("rejects %j as an answer to whether the key service checks transactions", value => {
      const result = envSchema.safeParse(setupPointedAtKeyService({ DERIVED_KEY_SERVICE_CHECKS_TRANSACTIONS: value }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toContainEqual(expect.objectContaining({ path: ["DERIVED_KEY_SERVICE_CHECKS_TRANSACTIONS"] }));
    });

    it("rejects a signer told its key service checks transactions when it is pointed at none", () => {
      const result = envSchema.safeParse(setup({ DERIVED_KEY_SERVICE_CHECKS_TRANSACTIONS: "true" }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toEqual([
        expect.objectContaining({
          path: ["DERIVED_KEY_SERVICE_CHECKS_TRANSACTIONS"],
          message: "DERIVED_KEY_SERVICE_CHECKS_TRANSACTIONS describes the key service at DERIVED_KEY_SERVICE_URL, so it is on only when one is named"
        })
      ]);
    });

    it("reaches a key service with no certificate of its own unless files are named", () => {
      const env = envSchema.parse(setupPointedAtKeyService());

      expect(env.DERIVED_KEY_SERVICE_CA_FILE).toBeUndefined();
      expect(env.DERIVED_KEY_SERVICE_CLIENT_CERT_FILE).toBeUndefined();
      expect(env.DERIVED_KEY_SERVICE_CLIENT_KEY_FILE).toBeUndefined();
    });

    it("reads certificate files a chart leaves blank as files that are not named", () => {
      const env = envSchema.parse(
        setupPointedAtKeyService({ DERIVED_KEY_SERVICE_CA_FILE: "", DERIVED_KEY_SERVICE_CLIENT_CERT_FILE: " ", DERIVED_KEY_SERVICE_CLIENT_KEY_FILE: "" })
      );

      expect(env.DERIVED_KEY_SERVICE_CA_FILE).toBeUndefined();
      expect(env.DERIVED_KEY_SERVICE_CLIENT_CERT_FILE).toBeUndefined();
      expect(env.DERIVED_KEY_SERVICE_CLIENT_KEY_FILE).toBeUndefined();
    });

    it("accepts the authorities of an https key service on their own", () => {
      const env = envSchema.parse(setupPointedAtKeyService({ DERIVED_KEY_SERVICE_URL: HTTPS_KEY_SERVICE_URL, DERIVED_KEY_SERVICE_CA_FILE: CA_FILE }));

      expect(env.DERIVED_KEY_SERVICE_CA_FILE).toBe(CA_FILE);
    });

    it("accepts the certificate and key a signer shows an https key service", () => {
      const env = envSchema.parse(setupPointedAtKeyService({ DERIVED_KEY_SERVICE_URL: HTTPS_KEY_SERVICE_URL, ...CLIENT_PAIR }));

      expect(env).toMatchObject(CLIENT_PAIR);
    });

    it.each([
      ["DERIVED_KEY_SERVICE_CLIENT_CERT_FILE", "DERIVED_KEY_SERVICE_CLIENT_KEY_FILE"],
      ["DERIVED_KEY_SERVICE_CLIENT_KEY_FILE", "DERIVED_KEY_SERVICE_CLIENT_CERT_FILE"]
    ])("rejects %s named without %s", (given, missing) => {
      const result = envSchema.safeParse(
        setupPointedAtKeyService({ DERIVED_KEY_SERVICE_URL: HTTPS_KEY_SERVICE_URL, [given]: CLIENT_PAIR[given as keyof typeof CLIENT_PAIR] })
      );

      expect(result.success).toBe(false);
      expect(result.error!.issues).toEqual([
        expect.objectContaining({
          path: [missing],
          message: "DERIVED_KEY_SERVICE_CLIENT_CERT_FILE and DERIVED_KEY_SERVICE_CLIENT_KEY_FILE are given together or not at all"
        })
      ]);
    });

    it.each([
      ["no key service is named", () => setup({ DERIVED_KEY_SERVICE_CA_FILE: CA_FILE, ...CLIENT_PAIR })],
      ["the key service is reached over http", () => setupPointedAtKeyService({ DERIVED_KEY_SERVICE_CA_FILE: CA_FILE, ...CLIENT_PAIR })]
    ])("rejects every certificate file named when %s", (_case, env) => {
      const result = envSchema.safeParse(env());

      expect(result.success).toBe(false);
      expect(result.error!.issues).toEqual(
        ["DERIVED_KEY_SERVICE_CA_FILE", "DERIVED_KEY_SERVICE_CLIENT_CERT_FILE", "DERIVED_KEY_SERVICE_CLIENT_KEY_FILE"].map(setting =>
          expect.objectContaining({
            path: [setting],
            message: "Certificates are used only with a key service at an https DERIVED_KEY_SERVICE_URL, so this file is named only when one is"
          })
        )
      );
    });

    it("rejects only the certificate file that is named when the key service is reached over http", () => {
      const result = envSchema.safeParse(setupPointedAtKeyService({ DERIVED_KEY_SERVICE_CA_FILE: CA_FILE }));

      expect(result.success).toBe(false);
      expect(result.error!.issues).toEqual([expect.objectContaining({ path: ["DERIVED_KEY_SERVICE_CA_FILE"] })]);
    });

    function setupPointedAtKeyService(overrides: Record<string, unknown> = {}) {
      return setup({
        DERIVATION_WALLET_MNEMONIC_V2: undefined,
        DERIVED_KEY_SERVICE_URL: KEY_SERVICE_URL,
        DERIVED_KEY_SERVICE_API_KEY: KEY_SERVICE_API_KEY,
        ...overrides
      });
    }
  });

  it("reads the workload's token from the directory the prod script allows by default", () => {
    expect(envSchema.parse(setup()).GCP_WORKLOAD_IDENTITY_TOKEN_FILE).toBe("/var/run/secrets/gcp-workload-identity/token");
  });

  it("rejects a KMS service account that is not an email address", () => {
    const result = envSchema.safeParse(setup({ GCP_KMS_SERVICE_ACCOUNT: "tx-signer" }));

    expect(result.success).toBe(false);
    expect(result.error!.issues).toContainEqual(expect.objectContaining({ path: ["GCP_KMS_SERVICE_ACCOUNT"] }));
  });

  function setup(overrides: Record<string, unknown> = {}) {
    return {
      ACCESS_API_KEY: faker.string.alphanumeric(32),
      FUNDING_WALLET_MNEMONIC_V2: faker.lorem.words(12),
      DERIVATION_WALLET_MNEMONIC_V2: faker.lorem.words(12),
      RPC_NODE_ENDPOINT: faker.internet.url(),
      ...overrides
    };
  }
});
