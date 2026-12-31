import { describe, expect, it } from "vitest";

import {
  CredentialsSchema,
  EndpointSchema,
  ENV_KEY_MESSAGE,
  EnvironmentVariableSchema,
  NO_PUBLIC_PORT_MESSAGE,
  PlacementSchema,
  ProfileSchema,
  RESERVED_ENV_VALUE_MESSAGE,
  SdlBuilderFormValuesSchema,
  SECRET_NAME_MESSAGE,
  ServiceExposeHTTPProxySchema,
  ServiceSchema,
  ServiceStorageSchema,
  VALID_IMAGE_NAME
} from "./sdlBuilder";

describe("ServiceStorageSchema", () => {
  it("surfaces a friendly required message instead of the raw type error when size is cleared", () => {
    const result = ServiceStorageSchema.safeParse({ size: null, unit: "Gi" });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["size"], message: "Storage is required." }));
    expect(result.error.issues.some(issue => /received null/i.test(issue.message))).toBe(false);
  });
});

describe("ServiceSchema", () => {
  it("validates a minimal valid service", () => {
    const result = ServiceSchema.safeParse({
      id: "svc-1",
      title: "web",
      image: "nginx:latest",
      profile: {
        cpu: 0.1,
        ram: 256,
        ramUnit: "Mi",
        storage: [{ size: 512, unit: "Mi" }]
      },
      expose: [{ port: 80, as: 80, global: true }],
      placementId: "placement-1",
      pricing: { amount: 1000, denom: "uakt" },
      count: 1
    });

    expect(result.success).toBe(true);
  });
});

describe("EnvironmentVariableSchema", () => {
  it("rejects a user-entered reserved key", () => {
    const result = EnvironmentVariableSchema.safeParse({ id: "user-1", key: "SSH_PUBKEY", value: "abc" });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["key"], message: '"SSH_PUBKEY" is a reserved variable name' }));
  });

  it("accepts the managed reserved entry whose id matches its key", () => {
    const result = EnvironmentVariableSchema.safeParse({ id: "SSH_PUBKEY", key: "SSH_PUBKEY", value: "abc" });

    expect(result.success).toBe(true);
  });

  it("accepts a non-reserved key", () => {
    const result = EnvironmentVariableSchema.safeParse({ id: "user-1", key: "FOO", value: "bar" });

    expect(result.success).toBe(true);
  });

  it("accepts a hyphenated plain key, which the SDL and the api's patch route both take", () => {
    const result = EnvironmentVariableSchema.safeParse({ id: "user-1", key: "MY-VAR", value: "bar" });

    expect(result.success).toBe(true);
  });

  it("rejects a plain key carrying an equals sign, which the stored entry cannot spell back", () => {
    const result = EnvironmentVariableSchema.safeParse({ id: "user-1", key: "A=B", value: "bar" });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["key"], message: ENV_KEY_MESSAGE }));
  });

  it("rejects a plain key carrying a space", () => {
    const result = EnvironmentVariableSchema.safeParse({ id: "user-1", key: "MY VAR", value: "bar" });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["key"], message: ENV_KEY_MESSAGE }));
  });

  it("rejects a plain value that opens with the reference prefix, which the api reserves", () => {
    const result = EnvironmentVariableSchema.safeParse({ id: "user-1", key: "FOO", value: "ac-milan", isSecret: false });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["value"], message: RESERVED_ENV_VALUE_MESSAGE }));
  });

  it("accepts a plain value that merely contains the prefix", () => {
    const result = EnvironmentVariableSchema.safeParse({ id: "user-1", key: "FOO", value: "milan-ac-x" });

    expect(result.success).toBe(true);
  });

  it("accepts a secret value that opens with the reference prefix, since it never reaches the SDL", () => {
    const result = EnvironmentVariableSchema.safeParse({ id: "user-1", key: "FOO", value: "ac-milan", isSecret: true });

    expect(result.success).toBe(true);
  });

  it("rejects a typed secret whose key cannot spell a reference name", () => {
    const result = EnvironmentVariableSchema.safeParse({ id: "user-1", key: "my.var", value: "hunter2", isSecret: true });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["key"], message: SECRET_NAME_MESSAGE }));
  });

  it("accepts a kept secret reference under any key, because the reference already carries the name", () => {
    const result = EnvironmentVariableSchema.safeParse({ id: "user-1", key: "my.var", value: "ac-secret://MY_VAR", isSecret: true });

    expect(result.success).toBe(true);
  });
});

describe("PlacementSchema", () => {
  it("accepts verification requirements independently of legacy signedBy", () => {
    const result = PlacementSchema.safeParse({
      id: "p-1",
      name: "dcloud",
      signedBy: { anyOf: [{ value: "akash1legacy" }], allOf: [] },
      verification: {
        minTier: 3,
        capabilities: ["persistent_storage", "bare_metal"],
        auditors: [{ value: "akash1auditor" }],
        auditorMode: "all",
        minAuditorCount: 2
      }
    });

    expect(result.success).toBe(true);
  });

  it.each([0, 5, 1.5])("rejects verification tier %s at the form schema boundary", minTier => {
    const result = PlacementSchema.safeParse({ id: "p-1", name: "dcloud", verification: { minTier } });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["verification", "minTier"] }));
  });

  it("rejects unknown verification capabilities at the form schema boundary", () => {
    const result = PlacementSchema.safeParse({
      id: "p-1",
      name: "dcloud",
      verification: { minTier: 1, capabilities: ["unknown_capability"] }
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["verification", "capabilities", 0] }));
  });

  it.each([4_294_967_296, -1, 1.5])("rejects verification auditor count %s outside protobuf uint32", minAuditorCount => {
    const result = PlacementSchema.safeParse({ id: "p-1", name: "dcloud", verification: { minTier: 1, minAuditorCount } });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["verification", "minAuditorCount"] }));
  });

  it("accepts the maximum protobuf uint32 auditor count", () => {
    const result = PlacementSchema.safeParse({ id: "p-1", name: "dcloud", verification: { minTier: 1, minAuditorCount: 4_294_967_295 } });

    expect(result.success).toBe(true);
  });

  it.each([" auditor", "auditor ", "cosmos1auditor"])('rejects verification auditor address "%s" like the Go SDL parser', value => {
    const result = PlacementSchema.safeParse({ id: "p-1", name: "dcloud", verification: { minTier: 1, auditors: [{ value }] } });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["verification", "auditors", 0, "value"] }));
  });
});

describe("SdlBuilderFormValuesSchema", () => {
  it("rejects a service whose placementId does not exist in placements[]", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [
        {
          id: "svc-1",
          title: "web",
          image: "nginx:latest",
          profile: { cpu: 0.1, ram: 256, ramUnit: "Mi", storage: [{ size: 512, unit: "Mi" }] },
          expose: [{ port: 80, as: 80, global: true }],
          placementId: "p-MISSING",
          pricing: { amount: 1000, denom: "uakt" },
          count: 1
        }
      ]
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({ path: ["services", 0, "placementId"], message: "Service references a placement that does not exist." })
    );
  });

  it("rejects duplicate placement names", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [
        { id: "p-1", name: "dcloud" },
        { id: "p-2", name: "dcloud" }
      ],
      services: [
        {
          id: "svc-1",
          title: "web",
          image: "nginx:latest",
          profile: { cpu: 0.1, ram: 256, ramUnit: "Mi", storage: [{ size: 512, unit: "Mi" }] },
          expose: [{ port: 80, as: 80, global: true }],
          placementId: "p-1",
          pricing: { amount: 1000, denom: "uakt" },
          count: 1
        }
      ]
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["placements", 0, "name"], message: "Placement name must be unique." }));
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["placements", 1, "name"], message: "Placement name must be unique." }));
  });

  it("rejects duplicate service titles", () => {
    const service = {
      id: "svc-1",
      title: "web",
      image: "nginx:latest",
      profile: { cpu: 0.1, ram: 256, ramUnit: "Mi", storage: [{ size: 512, unit: "Mi" }] },
      expose: [{ port: 80, as: 80, global: true }],
      placementId: "p-1",
      pricing: { amount: 1000, denom: "uakt" },
      count: 1
    };
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [service, { ...service, id: "svc-2" }]
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["services", 0, "title"], message: "Service name must be unique." }));
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["services", 1, "title"], message: "Service name must be unique." }));
  });

  it("accepts a valid endpoints array", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [
        {
          id: "svc-1",
          title: "web",
          image: "nginx:latest",
          profile: { cpu: 0.1, ram: 256, ramUnit: "Mi", storage: [{ size: 512, unit: "Mi" }] },
          expose: [{ port: 80, as: 80, global: true }],
          placementId: "p-1",
          pricing: { amount: 1000, denom: "uakt" },
          count: 1
        }
      ],
      endpoints: [{ id: "e-1", name: "endpoint-1" }]
    });

    expect(result.success).toBe(true);
  });

  it("rejects duplicate endpoint names", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [
        {
          id: "svc-1",
          title: "web",
          image: "nginx:latest",
          profile: { cpu: 0.1, ram: 256, ramUnit: "Mi", storage: [{ size: 512, unit: "Mi" }] },
          expose: [{ port: 80, as: 80, global: true }],
          placementId: "p-1",
          pricing: { amount: 1000, denom: "uakt" },
          count: 1
        }
      ],
      endpoints: [
        { id: "e-1", name: "endpoint-1" },
        { id: "e-2", name: "endpoint-1" }
      ]
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["endpoints", 0, "name"], message: "Endpoint name must be unique." }));
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["endpoints", 1, "name"], message: "Endpoint name must be unique." }));
  });

  it("accepts a vm service with its single managed SSH expose", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [
        {
          ...vmService(),
          expose: [
            { port: 22, as: 22, proto: "tcp", global: true },
            { port: 80, as: 80, global: true }
          ]
        }
      ]
    });

    expect(result.success).toBe(true);
  });

  it("rejects a second row exposed as port 22 on a vm service", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [
        {
          ...vmService(),
          expose: [
            { port: 22, as: 22, proto: "tcp", global: true },
            { port: 8080, as: 22, global: true }
          ]
        }
      ]
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({ path: ["services", 0, "expose", 1, "port"], message: "Port 22 is reserved for SSH." })
    );
  });

  it("rejects a second row using container port 22 on a vm service", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [
        {
          ...vmService(),
          expose: [
            { port: 22, as: 22, proto: "tcp", global: true },
            { port: 22, as: 2222, global: true }
          ]
        }
      ]
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({ path: ["services", 0, "expose", 1, "port"], message: "Port 22 is reserved for SSH." })
    );
  });

  it("does not reserve port 22 on non-vm services", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [
        {
          ...vmService(),
          image: "nginx:latest",
          expose: [
            { port: 22, as: 22, proto: "tcp", global: true },
            { port: 8080, as: 22, global: true }
          ]
        }
      ]
    });

    expect(result.success).toBe(true);
  });

  it("exempts only the exact 22-to-22 row: a squatter exposed as 22 gets the error", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [
        {
          ...vmService(),
          expose: [
            { port: 8080, as: 22, global: true },
            { port: 22, as: 22, proto: "tcp", global: true }
          ]
        }
      ]
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({ path: ["services", 0, "expose", 0, "port"], message: "Port 22 is reserved for SSH." })
    );
  });

  it("requires an ssh key on a vm service even when the deployment-wide flag is off", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [{ ...vmService(), sshPubKey: "" }]
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["services", 0, "sshPubKey"], message: "SSH Public key is required." }));
  });

  it("requires an ssh key on a vm service that carries no key field at all", () => {
    const { sshPubKey: _omitted, ...serviceWithoutKey } = vmService();

    const result = SdlBuilderFormValuesSchema.safeParse({ placements: [{ id: "p-1", name: "dcloud" }], services: [serviceWithoutKey] });

    expect(result.error?.issues).toContainEqual(expect.objectContaining({ path: ["services", 0, "sshPubKey"], message: "SSH Public key is required." }));
  });

  it("asks a container service for no ssh key while the deployment-wide flag is on", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [{ ...vmService(), image: "nginx:latest", expose: [{ port: 80, as: 80, proto: "http", global: true }], sshPubKey: "" }],
      hasSSHKey: true
    });

    expect(result.success).toBe(true);
  });

  it("points a missing key at the vm service rather than a container listed before it", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [
        { ...vmService(), id: "svc-web", title: "web", image: "nginx:latest", expose: [{ port: 80, as: 80, proto: "http", global: true }], sshPubKey: "" },
        { ...vmService(), sshPubKey: "" }
      ],
      hasSSHKey: true
    });

    expect(result.error?.issues).toContainEqual(expect.objectContaining({ path: ["services", 1, "sshPubKey"], message: "SSH Public key is required." }));
    expect(result.error?.issues).not.toContainEqual(expect.objectContaining({ path: ["services", 0, "sshPubKey"] }));
  });

  it("rejects a whitespace-only ssh key on a vm service", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [{ ...vmService(), sshPubKey: "   " }]
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["services", 0, "sshPubKey"], message: "SSH Public key is required." }));
  });

  it("flags every storage entry that shares a name, including the first occurrence", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [
        {
          id: "svc-1",
          title: "web",
          image: "nginx:latest",
          profile: {
            cpu: 0.1,
            ram: 256,
            ramUnit: "Mi",
            storage: [
              { size: 512, unit: "Mi" },
              { size: 1, unit: "Gi", isPersistent: true, type: "beta3", name: "data", mount: "/mnt/a" },
              { size: 1, unit: "Gi", isPersistent: true, type: "beta3", name: "data", mount: "/mnt/b" }
            ]
          },
          expose: [{ port: 80, as: 80, global: true }],
          placementId: "p-1",
          pricing: { amount: 1000, denom: "uakt" },
          count: 1
        }
      ]
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({ path: ["services", 0, "profile", "storage", 1, "name"], message: "Storage name must be unique" })
    );
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({ path: ["services", 0, "profile", "storage", 2, "name"], message: "Storage name must be unique" })
    );
  });

  it("flags a duplicate name shared by a persistent and a RAM volume", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [
        {
          id: "svc-1",
          title: "web",
          image: "nginx:latest",
          profile: {
            cpu: 0.1,
            ram: 256,
            ramUnit: "Mi",
            storage: [
              { size: 512, unit: "Mi" },
              { size: 1, unit: "Gi", isPersistent: true, type: "beta3", name: "shared", mount: "/mnt/data" },
              { size: 1, unit: "Gi", isPersistent: false, type: "ram", name: "shared", mount: "/dev/shm" }
            ]
          },
          expose: [{ port: 80, as: 80, global: true }],
          placementId: "p-1",
          pricing: { amount: 1000, denom: "uakt" },
          count: 1
        }
      ]
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({ path: ["services", 0, "profile", "storage", 1, "name"], message: "Storage name must be unique" })
    );
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({ path: ["services", 0, "profile", "storage", 2, "name"], message: "Storage name must be unique" })
    );
  });

  it("accepts distinct storage names", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [
        {
          id: "svc-1",
          title: "web",
          image: "nginx:latest",
          profile: {
            cpu: 0.1,
            ram: 256,
            ramUnit: "Mi",
            storage: [
              { size: 512, unit: "Mi" },
              { size: 1, unit: "Gi", isPersistent: true, type: "beta3", name: "data", mount: "/mnt/data" },
              { size: 1, unit: "Gi", isPersistent: false, type: "ram", name: "shm", mount: "/dev/shm" }
            ]
          },
          expose: [{ port: 80, as: 80, global: true }],
          placementId: "p-1",
          pricing: { amount: 1000, denom: "uakt" },
          count: 1
        }
      ]
    });

    expect(result.success).toBe(true);
  });

  it("flags duplicate endpoint names even when a service image is invalid", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [
        {
          id: "svc-1",
          title: "web",
          image: "",
          profile: { cpu: 0.1, ram: 256, ramUnit: "Mi", storage: [{ size: 512, unit: "Mi" }] },
          expose: [{ port: 80, as: 80, global: true }],
          placementId: "p-1",
          pricing: { amount: 1000, denom: "uakt" },
          count: 1
        }
      ],
      endpoints: [
        { id: "e-1", name: "endpoint-1" },
        { id: "e-2", name: "endpoint-1" }
      ]
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["endpoints", 1, "name"], message: "Endpoint name must be unique." }));
  });

  it("asks for a public port on the first service when every port of every service is internal", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [serviceExposing("web", [false]), serviceExposing("db", [false, false])]
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toContainEqual(expect.objectContaining({ path: ["services", 0, "expose"], message: NO_PUBLIC_PORT_MESSAGE }));
  });

  it("leaves a form without services to the message that asks for one, rather than also asking for a public port", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({ placements: [{ id: "p-1", name: "dcloud" }], services: [] });

    expect(result.error?.issues.map(issue => issue.message)).toEqual(["At least one service is required."]);
  });

  it("accepts a deployment whose only public port is exposed by a later service beside an internal one", () => {
    const result = SdlBuilderFormValuesSchema.safeParse({
      placements: [{ id: "p-1", name: "dcloud" }],
      services: [serviceExposing("db", [false]), serviceExposing("web", [false, true])]
    });

    expect(result.success).toBe(true);
  });

  function serviceExposing(title: string, globals: boolean[]) {
    return {
      id: `svc-${title}`,
      title,
      image: "nginx:latest",
      profile: { cpu: 0.1, ram: 256, ramUnit: "Mi", storage: [{ size: 512, unit: "Mi" }] },
      expose: globals.map((global, index) => ({ port: 80 + index, as: 80 + index, global })),
      placementId: "p-1",
      pricing: { amount: 1000, denom: "uakt" },
      count: 1
    };
  }

  function vmService() {
    return {
      id: "svc-1",
      title: "vm",
      image: "ghcr.io/akash-network/ubuntu-2404-ssh:2",
      profile: { cpu: 0.1, ram: 256, ramUnit: "Mi", storage: [{ size: 512, unit: "Mi" }] },
      expose: [{ port: 22, as: 22, proto: "tcp", global: true }],
      placementId: "p-1",
      pricing: { amount: 1000, denom: "uakt" },
      count: 1,
      sshPubKey: "ssh-ed25519 AAAATESTKEY user@host"
    };
  }
});

describe("VALID_IMAGE_NAME", () => {
  it.each([
    "nginx",
    "0",
    "nginx:1.25-alpine",
    "library/nginx:latest",
    "x/y/z/w",
    "ghcr.io/akash-network/console:v1.2.3",
    "registry:5000/a/b",
    "localhost/app",
    "Registry-1.Docker.io/library/nginx",
    "my--registry.example.com:443/team/app",
    "registry.My--Host.io/app",
    "a__b",
    "a---b",
    "ghcr.io/org/a---bc",
    "a.b_c",
    "org/app@sha256:0123abcd",
    "ghcr.io/org/app:1.0@sha256:0123abcd"
  ])("accepts %j", image => {
    expect(VALID_IMAGE_NAME.test(image)).toBe(true);
  });

  it.each([
    "",
    "Nginx",
    "nginx/App",
    ".nginx",
    "nginx.",
    "nginx-",
    "a..b",
    "a___b",
    "a_-b",
    "a b",
    "-registry.io/app",
    "registry-.io/app",
    "registry.-io/app",
    "registry:port/app",
    "registry.io:5000:1/a",
    "registry:5000/",
    "a.b.c:/d",
    "a//b",
    "/a",
    "a/",
    "a:",
    "a@",
    "a:tag!",
    "a/b:tag:more",
    "a@sha256!x"
  ])("rejects %j", image => {
    expect(VALID_IMAGE_NAME.test(image)).toBe(false);
  });

  it.each([
    ["a host label followed by many dot-free characters", `0.${"0".repeat(50_000)}!`],
    ["many repeated path components", `0/${"00/".repeat(50_000)}!`],
    ["a long dotted path component", `0/0.${"0".repeat(50_000)}!`],
    ["a long hyphenated host label", `${"a-".repeat(25_000)}!`],
    ["many dotted host labels", `${"a.".repeat(25_000)}a!`]
  ])("rejects %s without backtracking exponentially", (_, image) => {
    const startedAt = performance.now();

    const isValid = VALID_IMAGE_NAME.test(image);

    expect(isValid).toBe(false);
    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });
});

describe("CredentialsSchema", () => {
  it("rejects a registry password shorter than 6 characters", () => {
    const result = CredentialsSchema.safeParse({ host: "docker.io", username: "alice", password: "12345" });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["password"], message: "Registry password must be at least 6 characters." }));
  });

  it("rejects registry credentials without a username", () => {
    const result = CredentialsSchema.safeParse({ host: "docker.io", username: "", password: "123456" });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toContainEqual(expect.objectContaining({ path: ["username"], message: "Registry username is required." }));
  });

  it("accepts a registry password of at least 6 characters", () => {
    const result = CredentialsSchema.safeParse({ host: "docker.io", username: "alice", password: "123456" });

    expect(result.success).toBe(true);
  });
});

describe("ServiceExposeHTTPProxySchema", () => {
  it("rejects buffersNumber set without buffersSize", () => {
    const result = ServiceExposeHTTPProxySchema.safeParse({ buffersNumber: 4 });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({ path: ["buffersSize"], message: "Buffers number and buffers size must be set together." })
    );
  });

  it("rejects buffersSize set without buffersNumber", () => {
    const result = ServiceExposeHTTPProxySchema.safeParse({ buffersSize: 4096 });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({ path: ["buffersNumber"], message: "Buffers number and buffers size must be set together." })
    );
  });

  it("rejects a bufferSize above its cap", () => {
    const result = ServiceExposeHTTPProxySchema.safeParse({ bufferSize: 200000 });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["bufferSize"], message: "Buffer size must be at most 131072 bytes." }));
  });

  it("rejects a buffersNumber above its cap", () => {
    const result = ServiceExposeHTTPProxySchema.safeParse({ buffersNumber: 20, buffersSize: 4096 });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["buffersNumber"], message: "Buffers number must be at most 16." }));
  });

  it("rejects a busyBuffersSize above its cap", () => {
    const result = ServiceExposeHTTPProxySchema.safeParse({ busyBuffersSize: 300000 });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({ path: ["busyBuffersSize"], message: "Busy buffers size must be at most 262144 bytes." })
    );
  });

  it("rejects a buffersNumber below 2", () => {
    const result = ServiceExposeHTTPProxySchema.safeParse({ buffersNumber: 1, buffersSize: 4096 });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["buffersNumber"], message: "Buffers number must be at least 2." }));
  });

  it("rejects a fractional proxy value", () => {
    const result = ServiceExposeHTTPProxySchema.safeParse({ bufferSize: 1.5 });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["bufferSize"] }));
  });

  it("reports the cross-field and bound issues alongside a fractional proxy value", () => {
    const result = ServiceExposeHTTPProxySchema.safeParse({ buffersNumber: 1.5 });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toEqual([
      expect.objectContaining({ path: ["buffersNumber"], message: "Expected integer, received float" }),
      expect.objectContaining({ path: ["buffersNumber"], message: "Buffers number must be at least 2." }),
      expect.objectContaining({ path: ["buffersSize"], message: "Buffers number and buffers size must be set together." })
    ]);
  });

  it("accepts a whole-number proxy value", () => {
    const result = ServiceExposeHTTPProxySchema.safeParse({ connectTimeout: 30 });

    expect(result.success).toBe(true);
  });

  it("rejects a busyBuffersSize outside the buffer bounds", () => {
    const result = ServiceExposeHTTPProxySchema.safeParse({ bufferSize: 4096, buffersNumber: 2, buffersSize: 4096, busyBuffersSize: 100000 });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({ path: ["busyBuffersSize"], message: "Busy buffers size must be between 4096 and 4096 bytes for these buffer settings." })
    );
  });

  it("accepts a busyBuffersSize within the buffer bounds", () => {
    const result = ServiceExposeHTTPProxySchema.safeParse({ bufferSize: 4096, buffersNumber: 4, buffersSize: 4096, busyBuffersSize: 8192 });

    expect(result.success).toBe(true);
  });

  it("rejects a buffer geometry that leaves no room for busy buffers even when busy is unset", () => {
    const result = ServiceExposeHTTPProxySchema.safeParse({ bufferSize: 131072, buffersNumber: 2, buffersSize: 1 });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({
        path: ["busyBuffersSize"],
        message: "These buffer settings leave no room for busy buffers; increase buffers number or buffers size."
      })
    );
  });

  it("rejects a busyBuffersSize set without any buffer size", () => {
    const result = ServiceExposeHTTPProxySchema.safeParse({ busyBuffersSize: 8192 });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({ path: ["busyBuffersSize"], message: "Set a buffer size or buffers size before busy buffers size." })
    );
  });

  it("accepts a bufferSize alone since the provider fills the pool from it", () => {
    const result = ServiceExposeHTTPProxySchema.safeParse({ bufferSize: 4096 });

    expect(result.success).toBe(true);
  });

  it("accepts a full valid proxy object", () => {
    const result = ServiceExposeHTTPProxySchema.safeParse({
      bufferingDisable: true,
      bufferSize: 4096,
      buffersNumber: 8,
      buffersSize: 4096,
      busyBuffersSize: 8192,
      connectTimeout: 30
    });

    expect(result.success).toBe(true);
  });

  it("accepts an empty object as the unset case", () => {
    const result = ServiceExposeHTTPProxySchema.safeParse({});

    expect(result.success).toBe(true);
  });
});

describe("EndpointSchema", () => {
  it("rejects a name with invalid characters", () => {
    const result = EndpointSchema.safeParse({ id: "e-1", name: "Endpoint_1!" });
    expect(result.success).toBe(false);
  });

  it("accepts a valid lowercase-dashed name", () => {
    const result = EndpointSchema.safeParse({ id: "e-1", name: "endpoint-1" });
    expect(result.success).toBe(true);
  });
});

describe("ProfileSchema cpu architecture", () => {
  it.each(["amd64", "arm64"])("accepts %s", arch => {
    expect(ProfileSchema.safeParse(buildProfile(arch)).success).toBe(true);
  });

  it("accepts a profile that names no architecture", () => {
    expect(ProfileSchema.safeParse(buildProfile(undefined)).success).toBe(true);
  });

  it("rejects an architecture outside the SDL enum", () => {
    const result = ProfileSchema.safeParse(buildProfile("sparc64"));

    expect(result.success).toBe(false);
    expect((result as { error: { issues: { path: (string | number)[] }[] } }).error.issues).toContainEqual(expect.objectContaining({ path: ["arch"] }));
  });

  function buildProfile(arch: string | undefined) {
    return {
      cpu: 0.5,
      ...(arch === undefined ? {} : { arch }),
      ram: 512,
      ramUnit: "Mi",
      storage: [{ size: 512, unit: "Mi", isPersistent: false }]
    };
  }
});
