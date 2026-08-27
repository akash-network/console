import yaml from "js-yaml";
import { describe, expect, it } from "vitest";

import { LOG_COLLECTOR_IMAGE } from "@src/config/log-collector.config";
import type { PlacementType, SdlBuilderFormValuesType, ServiceExposeHTTPProxyType, ServiceType } from "@src/types";
import { getManifest } from "@src/utils/deploymentData/v1beta3";
import { buildCommand, generateSdl } from "./sdlGenerator";

const fullProxy: ServiceExposeHTTPProxyType = {
  bufferingDisable: true,
  bufferSize: 8192,
  buffersNumber: 4,
  buffersSize: 4096,
  busyBuffersSize: 16384,
  connectTimeout: 5000
};

describe("sdlGenerator", () => {
  describe(generateSdl.name, () => {
    it("includes permissions params for log-collector services", () => {
      const result = generateSdl(buildFormValues(buildLogCollectorService()));
      const parsed = yaml.load(result) as { services: Record<string, ServiceType> };

      expect(parsed.services["web-log-collector"].params).toEqual({
        permissions: {
          read: ["deployment", "logs", "events"]
        }
      });
    });

    it("does not include permissions params for non-log-collector services", () => {
      const result = generateSdl(buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest" })));
      const parsed = yaml.load(result) as { services: Record<string, { params?: unknown }> };

      expect(parsed.services["web"].params).toBeUndefined();
    });

    it("preserves params.tee carried on the service model", () => {
      const result = generateSdl(buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest", params: { tee: "cpu" } })));
      const parsed = yaml.load(result) as { services: Record<string, { params?: { tee?: string } }> };

      expect(parsed.services.web.params?.tee).toBe("cpu");
    });

    it("merges params.tee alongside log-collector permissions", () => {
      const result = generateSdl(buildFormValues(buildLogCollectorService({ params: { tee: "cpu-gpu" } })));
      const parsed = yaml.load(result) as { services: Record<string, { params?: { tee?: string; permissions?: unknown } }> };

      expect(parsed.services["web-log-collector"].params).toEqual({
        permissions: { read: ["deployment", "logs", "events"] },
        tee: "cpu-gpu"
      });
    });

    it("writes the permissions a service carries", () => {
      const result = generateSdl(
        buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest", params: { permissions: { read: ["logs"] } } }))
      );
      const parsed = yaml.load(result) as { services: Record<string, { params?: unknown }> };

      expect(parsed.services.web.params).toEqual({ permissions: { read: ["logs"] } });
    });

    it("grants a log collector its own permissions over the ones it carries", () => {
      const result = generateSdl(buildFormValues(buildLogCollectorService({ params: { permissions: { read: ["logs"] } } })));
      const parsed = yaml.load(result) as { services: Record<string, { params?: unknown }> };

      expect(parsed.services["web-log-collector"].params).toEqual({ permissions: { read: ["deployment", "logs", "events"] } });
    });

    it("writes the tokens a service imported across lines while its command text still matches them", () => {
      const command = { command: "sh\n-c\necho a\necho b\n", importedCommand: ["sh", "-c", "echo a\necho b\n"] };
      const result = generateSdl(buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest", command })));

      expect(commandOf(result)).toEqual(["sh", "-c", "echo a\necho b\n"]);
    });

    it("splits the command text by line once it no longer matches the imported tokens", () => {
      const command = { command: "sh\n-c\necho a", importedCommand: ["sh", "-c", "echo a\necho b\n"] };
      const result = generateSdl(buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest", command })));

      expect(commandOf(result)).toEqual(["sh", "-c", "echo a"]);
    });

    it("writes the args a service imported across lines while its args text still matches them", () => {
      const command = { arg: "  --flag", importedArg: ["  --flag"] };
      const result = generateSdl(buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest", command })));

      expect(argsOf(result)).toEqual(["  --flag"]);
    });

    it("writes no command or args for a service that has none", () => {
      const result = generateSdl(buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest" })));

      expect(commandOf(result)).toBeUndefined();
      expect(argsOf(result)).toBeUndefined();
    });

    it("writes the protocol of a udp port", () => {
      const result = generateSdl(
        buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest", expose: [{ port: 53, as: 53, proto: "udp", global: true, to: [] }] }))
      );

      expect(exposeOf(result).proto).toBe("udp");
    });

    it("emits gpu.attributes.interconnect as an empty array for an implicit opt-in", () => {
      const result = generateSdl(buildFormValues(buildGpuService({ interconnect: {} })));

      expect(gpuAttributesOf(result).interconnect).toEqual([]);
    });

    it("emits gpu.attributes.interconnect with the group for an explicit opt-in", () => {
      const result = generateSdl(buildFormValues(buildGpuService({ interconnect: { group: "pair0" } })));

      expect(gpuAttributesOf(result).interconnect).toEqual({ group: "pair0" });
    });

    it("preserves an explicitly empty group rather than collapsing it to an implicit opt-in", () => {
      const result = generateSdl(buildFormValues(buildGpuService({ interconnect: { group: "" } })));

      expect(gpuAttributesOf(result).interconnect).toEqual({ group: "" });
    });

    it("does not emit an interconnect attribute when the gpu profile did not opt in", () => {
      const result = generateSdl(buildFormValues(buildGpuService({ interconnect: undefined })));

      expect(gpuAttributesOf(result)).not.toHaveProperty("interconnect");
    });

    it("emits the interconnect attribute before vendor to match the canonical key order", () => {
      const result = generateSdl(buildFormValues(buildGpuService({ interconnect: {} })));

      expect(Object.keys(gpuAttributesOf(result))).toEqual(["interconnect", "vendor"]);
    });

    it("writes a gpu model picked in two rows once, since the chain refuses one listed twice", () => {
      const gpuModels = [
        { vendor: "nvidia", name: "rtx3090" },
        { vendor: "nvidia", name: "rtx5090" },
        { vendor: "nvidia", name: "rtx5090" }
      ];

      const result = generateSdl(buildFormValues(buildGpuService({ gpuModels })));

      expect(gpuAttributesOf(result).vendor).toEqual({ nvidia: [{ model: "rtx3090" }, { model: "rtx5090" }] });
    });

    it("keeps one gpu model in every distinct memory and interface pin, and drops rows that name no model", () => {
      const gpuModels = [
        { vendor: "nvidia", name: "a100" },
        { vendor: "nvidia", name: "a100", memory: "80Gi" },
        { vendor: "nvidia", name: "a100", memory: "80Gi", interface: "sxm" },
        { vendor: "nvidia", name: "a100", memory: "80Gi", interface: "sxm" },
        { vendor: "nvidia", name: "a100", interface: "pcie" },
        { vendor: "nvidia" }
      ];

      const result = generateSdl(buildFormValues(buildGpuService({ gpuModels })));

      expect(gpuAttributesOf(result).vendor).toEqual({
        nvidia: [{ model: "a100" }, { model: "a100", ram: "80Gi" }, { model: "a100", ram: "80Gi", interface: "sxm" }, { model: "a100", interface: "pcie" }]
      });
    });

    it("leaves a vendor open to any model when none of its rows names one", () => {
      const result = generateSdl(buildFormValues(buildGpuService({ gpuModels: [{ vendor: "nvidia" }] })));

      expect(gpuAttributesOf(result).vendor).toEqual({ nvidia: null });
    });

    it("injects the location-region attribute, lowercased, when the placement picks a single region", () => {
      const formValues = buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest" }));
      formValues.placements[0].regions = ["US-West"];
      const result = generateSdl(formValues);
      const parsed = yaml.load(result) as { profiles: { placement: Record<string, { attributes?: Record<string, string> }> } };

      expect(parsed.profiles.placement["dcloud"].attributes).toMatchObject({ "location-region": "us-west" });
    });

    it("does not inject location-region when the placement picks no region", () => {
      const formValues = buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest" }));
      formValues.placements[0].regions = [];
      const parsed = yaml.load(generateSdl(formValues)) as { profiles: { placement: Record<string, { attributes?: Record<string, string> }> } };

      expect(parsed.profiles.placement["dcloud"].attributes?.["location-region"]).toBeUndefined();
    });

    it("does not inject location-region when the placement picks several regions, since one attribute can't name them all", () => {
      const formValues = buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest" }));
      formValues.placements[0].regions = ["us-west", "eu-west"];
      const parsed = yaml.load(generateSdl(formValues)) as { profiles: { placement: Record<string, { attributes?: Record<string, string> }> } };

      expect(parsed.profiles.placement["dcloud"].attributes?.["location-region"]).toBeUndefined();
    });

    it("emits verification requirements alongside legacy signedBy", () => {
      const formValues = buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest" }));
      formValues.placements[0].signedBy = { anyOf: [{ value: "akash1legacy" }], allOf: [] };
      formValues.placements[0].verification = {
        minTier: 3,
        capabilities: ["persistent_storage", "bare_metal"],
        auditors: [{ value: "akash1auditor1" }, { value: "akash1auditor2" }],
        auditorMode: "all",
        minAuditorCount: 2
      };

      const parsed = yaml.load(generateSdl(formValues)) as {
        profiles: { placement: Record<string, { signedBy?: unknown; verification?: unknown }> };
      };

      expect(parsed.profiles.placement.dcloud).toMatchObject({
        signedBy: { anyOf: ["akash1legacy"] },
        verification: {
          min_tier: 3,
          capabilities: ["persistent_storage", "bare_metal"],
          auditors: ["akash1auditor1", "akash1auditor2"],
          auditor_mode: "all",
          min_auditor_count: 2
        }
      });
    });

    it("omits verification when the placement has no requirement", () => {
      const parsed = yaml.load(generateSdl(buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest" })))) as {
        profiles: { placement: Record<string, { verification?: unknown }> };
      };

      expect(parsed.profiles.placement.dcloud.verification).toBeUndefined();
    });

    it("omits empty optional verification collections", () => {
      const formValues = buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest" }));
      formValues.placements[0].verification = { minTier: 1, capabilities: [], auditors: [] };
      const parsed = yaml.load(generateSdl(formValues)) as {
        profiles: { placement: Record<string, { verification: Record<string, unknown> }> };
      };

      expect(parsed.profiles.placement.dcloud.verification).toEqual({ min_tier: 1 });
    });

    it("throws when a service references a placementId that does not exist", () => {
      const formValues = {
        placements: [{ id: "p-1", name: "dcloud" }],
        services: [buildLogCollectorService({ title: "web", image: "nginx:latest", placementId: "p-MISSING" })]
      } as SdlBuilderFormValuesType;

      expect(() => generateSdl(formValues)).toThrow(/unknown placementId/);
    });

    it("emits a placement profile for a placement without services", () => {
      const formValues = buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest" }));
      formValues.placements.push({ id: "p-2", name: "placement-1", regions: ["eu-west"] } as PlacementType);
      const result = generateSdl(formValues);
      const parsed = yaml.load(result) as { profiles: { placement: Record<string, { attributes?: Record<string, string> }> }; deployment: object };

      expect(Object.keys(parsed.profiles.placement)).toEqual(["dcloud", "placement-1"]);
      expect(parsed.profiles.placement["placement-1"].attributes).toMatchObject({ "location-region": "eu-west" });
      expect(Object.keys(parsed.deployment)).toEqual(["web"]);
    });

    it("deduplicates placement profiles when multiple services share a placementId", () => {
      const formValues = buildFormValues(
        buildLogCollectorService({ title: "web", image: "nginx:latest" }),
        buildLogCollectorService({ title: "api", image: "node:18-alpine" })
      );
      const result = generateSdl(formValues);
      const parsed = yaml.load(result) as { profiles: { placement: Record<string, { pricing: Record<string, unknown> }> } };

      expect(Object.keys(parsed.profiles.placement)).toEqual(["dcloud"]);
      expect(Object.keys(parsed.profiles.placement["dcloud"].pricing)).toEqual(["web", "api"]);
    });

    it("drops a declared endpoint that no port references", () => {
      const formValues = buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest" }));
      formValues.endpoints = [{ id: "e-1", name: "endpoint-1" }];
      const result = generateSdl(formValues);
      const parsed = yaml.load(result) as { endpoints?: Record<string, { kind: string }> };

      expect(parsed.endpoints).toBeUndefined();
    });

    it("emits an endpoint referenced by a port's ipName with kind ip", () => {
      const service = buildLogCollectorService({ title: "web", image: "nginx:latest" });
      service.expose[0].ipName = "endpoint-1";
      const formValues = buildFormValues(service);
      formValues.endpoints = [{ id: "e-1", name: "endpoint-1" }];
      const result = generateSdl(formValues);
      const parsed = yaml.load(result) as { endpoints?: Record<string, { kind: string }> };

      expect(parsed.endpoints).toEqual({ "endpoint-1": { kind: "ip" } });
    });

    it("omits reclamation when reclamationMinWindow is unset", () => {
      const result = generateSdl(buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest" })));
      const parsed = yaml.load(result) as { reclamation?: unknown };

      expect(parsed.reclamation).toBeUndefined();
    });

    it.each([["1h"], ["4h"], ["24h"], ["72h"]] as const)("emits reclamation.min_window %s when reclamationMinWindow is set", minWindow => {
      const formValues = buildFormValues(buildLogCollectorService({ title: "web", image: "nginx:latest" }));
      formValues.reclamationMinWindow = minWindow;
      const result = generateSdl(formValues);
      const parsed = yaml.load(result) as { reclamation?: { min_window?: string } };

      expect(parsed.reclamation).toEqual({ min_window: minWindow });
    });

    it("emits http_options.proxy with the correct snake_case keys and values for a full proxy block", () => {
      const service = buildLogCollectorService({ title: "web", image: "nginx:latest", expose: [buildExpose(fullProxy)] });
      const parsed = yaml.load(generateSdl(buildFormValues(service))) as { services: Record<string, { expose: { http_options?: { proxy?: unknown } }[] }> };

      expect(parsed.services.web.expose[0].http_options?.proxy).toEqual({
        buffering_disable: true,
        buffer_size: 8192,
        buffers_number: 4,
        buffers_size: 4096,
        busy_buffers_size: 16384,
        connect_timeout: 5000
      });
    });

    it("omits http_options.proxy entirely when httpOptions has no proxy field", () => {
      const service = buildLogCollectorService({ title: "web", image: "nginx:latest", expose: [buildExpose(undefined)] });
      const parsed = yaml.load(generateSdl(buildFormValues(service))) as { services: Record<string, { expose: { http_options?: { proxy?: unknown } }[] }> };

      expect(parsed.services.web.expose[0].http_options).not.toHaveProperty("proxy");
    });

    it("omits the proxy block entirely when every field collapses to unset (bufferingDisable explicitly false)", () => {
      const service = buildLogCollectorService({ title: "web", image: "nginx:latest", expose: [buildExpose({ bufferingDisable: false })] });
      const parsed = yaml.load(generateSdl(buildFormValues(service))) as { services: Record<string, { expose: { http_options?: { proxy?: unknown } }[] }> };

      expect(parsed.services.web.expose[0].http_options).not.toHaveProperty("proxy");
    });

    it("emits every args token as its own array element", () => {
      const service = buildLogCollectorService({
        title: "web",
        image: "nginx:latest",
        command: { command: "/tini\n-s\n--", arg: "bash\n-c\nmkdir -p /data; apt update; sleep infinity;" }
      });
      const parsed = yaml.load(generateSdl(buildFormValues(service))) as { services: Record<string, { command?: string[]; args?: string[] }> };

      expect(parsed.services.web.command).toEqual(["/tini", "-s", "--"]);
      expect(parsed.services.web.args).toEqual(["bash", "-c", "mkdir -p /data; apt update; sleep infinity;"]);
    });

    it("emits args without a command when only args are set", () => {
      const service = buildLogCollectorService({ title: "web", image: "nginx:latest", command: { command: "", arg: "--port\n8080" } });
      const parsed = yaml.load(generateSdl(buildFormValues(service))) as { services: Record<string, { command?: string[]; args?: string[] }> };

      expect(parsed.services.web).not.toHaveProperty("command");
      expect(parsed.services.web.args).toEqual(["--port", "8080"]);
    });

    it("does not emit args when the arg field is blank", () => {
      const service = buildLogCollectorService({ title: "web", image: "nginx:latest", command: { command: "nginx", arg: "" } });
      const parsed = yaml.load(generateSdl(buildFormValues(service))) as { services: Record<string, { command?: string[]; args?: string[] }> };

      expect(parsed.services.web.command).toEqual(["nginx"]);
      expect(parsed.services.web).not.toHaveProperty("args");
    });

    it("emits a secret reference in place of a typed secret value, so the value never reaches the SDL", () => {
      const service = buildLogCollectorService({
        title: "web",
        image: "nginx",
        env: [
          { id: "k", key: "API_KEY", value: "hunter2", isSecret: true },
          { id: "p", key: "PORT", value: "80" }
        ]
      });

      const sdl = generateSdl(buildFormValues(service), { sealSecrets: true });

      expect(envOf(sdl)).toEqual(["API_KEY=ac-secret://API_KEY", "PORT=80"]);
      expect(sdl).not.toContain("hunter2");
    });

    it("carries a kept secret reference through verbatim", () => {
      const service = buildLogCollectorService({
        title: "web",
        image: "nginx",
        env: [{ id: "k", key: "DB_URL", value: "ac-secret://SHARED_DB", isSecret: true }]
      });

      expect(envOf(generateSdl(buildFormValues(service)))).toEqual(["DB_URL=ac-secret://SHARED_DB"]);
    });

    it("emits a reference for a secret with no value yet, so a restored draft still knows it is a secret", () => {
      const service = buildLogCollectorService({ title: "web", image: "nginx", env: [{ id: "k", key: "API_KEY", value: "", isSecret: true }] });

      expect(envOf(generateSdl(buildFormValues(service), { sealSecrets: true }))).toEqual(["API_KEY=ac-secret://API_KEY"]);
    });

    it("blanks a secret value rather than writing it out when no reference is minted, so an unsealed document never carries it", () => {
      const service = buildLogCollectorService({ title: "web", image: "nginx", env: [{ id: "k", key: "API_KEY", value: "hunter2", isSecret: true }] });

      expect(envOf(generateSdl(buildFormValues(service)))).toEqual(["API_KEY="]);
    });

    it("emits registry credentials as typed unless asked to seal them", () => {
      const credentials = { host: "ghcr.io", username: "alice", password: "hunter22" };
      const service = buildLogCollectorService({ title: "web", image: "nginx", hasCredentials: true, credentials });

      expect(credentialsOf(generateSdl(buildFormValues(service)))).toEqual(credentials);
    });

    it("emits sealed registry credentials as references, so the password never reaches the SDL", () => {
      const service = buildLogCollectorService({
        title: "web",
        image: "nginx",
        hasCredentials: true,
        credentials: { host: "ghcr.io", username: "alice", password: "hunter22" }
      });

      const sdl = generateSdl(buildFormValues(service), { sealSecrets: true });

      expect(credentialsOf(sdl)).toEqual({ host: "ghcr.io", username: "ac-secret://REGISTRY_USERNAME", password: "ac-secret://REGISTRY_PASSWORD" });
      expect(sdl).not.toContain("hunter22");
    });

    function envOf(sdl: string): string[] | undefined {
      return (yaml.load(sdl) as { services: Record<string, { env?: string[] }> }).services.web?.env;
    }

    function exposeOf(sdl: string): { proto?: string } {
      return (yaml.load(sdl) as { services: Record<string, { expose: { proto?: string }[] }> }).services.web.expose[0];
    }

    function commandOf(sdl: string): string[] | undefined {
      return (yaml.load(sdl) as { services: Record<string, { command?: string[] }> }).services.web.command;
    }

    function argsOf(sdl: string): string[] | undefined {
      return (yaml.load(sdl) as { services: Record<string, { args?: string[] }> }).services.web.args;
    }

    function credentialsOf(sdl: string): Record<string, string> | undefined {
      return (yaml.load(sdl) as { services: Record<string, { credentials?: Record<string, string> }> }).services.web?.credentials;
    }

    function buildLogCollectorService(overrides?: Partial<ServiceType>): ServiceType {
      return {
        id: overrides?.title ? `${overrides.title}-id` : "web-log-collector",
        title: "web-log-collector",
        image: LOG_COLLECTOR_IMAGE,
        profile: {
          cpu: 0.1,
          ram: 256,
          ramUnit: "Mi",
          storage: [{ size: 512, unit: "Mi", isPersistent: false }],
          hasGpu: false,
          gpu: 0
        },
        expose: [{ port: 80, as: 80, global: true, to: [] }],
        placementId: "p-1",
        pricing: { amount: 1000, denom: "uakt" },
        count: 1,
        ...overrides
      } as ServiceType;
    }

    function buildFormValues(...services: ServiceType[]): SdlBuilderFormValuesType {
      const placement: PlacementType = { id: "p-1", name: "dcloud" };
      return {
        placements: [placement],
        services
      } as SdlBuilderFormValuesType;
    }

    function buildGpuService(opts: { interconnect?: { group?: string }; gpuModels?: ServiceType["profile"]["gpuModels"] }): ServiceType {
      return {
        id: "web-id",
        title: "web",
        image: "tensorflow/tensorflow:latest-gpu",
        profile: {
          cpu: 1,
          ram: 2,
          ramUnit: "Gi",
          storage: [{ size: 10, unit: "Gi", isPersistent: false }],
          hasGpu: true,
          gpu: 1,
          gpuModels: opts.gpuModels ?? [{ vendor: "nvidia", name: "a100", memory: "80Gi", interface: "sxm" }],
          interconnect: opts.interconnect
        },
        expose: [{ port: 8080, as: 80, global: true, to: [] }],
        placementId: "p-1",
        pricing: { amount: 1000, denom: "uakt" },
        count: 1
      } as ServiceType;
    }

    function buildExpose(proxy: ServiceExposeHTTPProxyType | undefined): ServiceType["expose"][number] {
      return {
        port: 80,
        as: 80,
        global: true,
        to: [],
        hasCustomHttpOptions: true,
        httpOptions: {
          maxBodySize: 1048576,
          readTimeout: 60000,
          sendTimeout: 60000,
          nextTries: 3,
          nextTimeout: 60000,
          nextCases: ["error"],
          proxy
        }
      };
    }

    function gpuAttributesOf(sdl: string): Record<string, unknown> {
      const parsed = yaml.load(sdl) as { profiles: { compute: Record<string, { resources: { gpu: { attributes: Record<string, unknown> } } }> } };
      return parsed.profiles.compute.web.resources.gpu.attributes;
    }
  });

  describe(buildCommand.name, () => {
    it("returns an empty array for an empty string", () => {
      expect(buildCommand("")).toEqual([]);
    });

    it("returns a single-element array for a single line", () => {
      expect(buildCommand("echo 'foo'")).toEqual(["echo 'foo'"]);
    });

    it("splits newline-separated tokens into an array", () => {
      expect(buildCommand("sh\n-c")).toEqual(["sh", "-c"]);
    });

    it("keeps a script token as its own array element", () => {
      expect(buildCommand("sh\n-c\nfoo")).toEqual(["sh", "-c", "foo"]);
    });

    it("does not force a sh -c wrapper for multi-token commands", () => {
      expect(buildCommand("bash\n-lc")).toEqual(["bash", "-lc"]);
    });

    it("drops empty lines and trailing newlines", () => {
      expect(buildCommand("foo\nbar\n")).toEqual(["foo", "bar"]);
      expect(buildCommand("foo\nbar\n\n")).toEqual(["foo", "bar"]);
    });

    it("trims whitespace around each token", () => {
      expect(buildCommand(" foo \n bar ")).toEqual(["foo", "bar"]);
    });
  });
});

describe("proxy manifest round-trip", () => {
  it("carries a full proxy block from form values through the generated SDL onto the manifest", () => {
    const placement: PlacementType = { id: "p-1", name: "dcloud" };
    const service: ServiceType = {
      id: "web-id",
      title: "web",
      image: "nginx:latest",
      profile: {
        cpu: 0.5,
        ram: 512,
        ramUnit: "Mi",
        storage: [{ size: 512, unit: "Mi", isPersistent: false }],
        hasGpu: false,
        gpu: 0
      },
      expose: [
        {
          port: 80,
          as: 80,
          global: true,
          to: [],
          hasCustomHttpOptions: true,
          httpOptions: {
            maxBodySize: 1048576,
            readTimeout: 60000,
            sendTimeout: 60000,
            nextTries: 3,
            nextTimeout: 60000,
            nextCases: ["error"],
            proxy: fullProxy
          }
        }
      ],
      placementId: "p-1",
      pricing: { amount: 1000, denom: "uakt" },
      count: 1
    } as ServiceType;
    const formValues = { placements: [placement], services: [service] } as SdlBuilderFormValuesType;

    const regenerated = generateSdl(formValues);
    const parsedYaml = yaml.load(regenerated);
    const groups = getManifest(parsedYaml);

    expect(groups[0].services[0].expose[0].httpOptions?.proxy).toEqual(fullProxy);
  });
});

describe("CPU architecture", () => {
  it("writes no cpu attributes when the service names no architecture", () => {
    const parsed = yaml.load(generateSdl(buildArchFormValues(undefined))) as ComputeYaml;

    expect(parsed.profiles.compute.web.resources.cpu).toEqual({ units: 0.5 });
  });

  it.each(["amd64", "arm64"] as const)("writes %s as a cpu arch attribute", arch => {
    const parsed = yaml.load(generateSdl(buildArchFormValues(arch))) as ComputeYaml;

    expect(parsed.profiles.compute.web.resources.cpu).toEqual({ units: 0.5, attributes: { arch } });
  });

  it("produces byte-identical SDL to a service with no architecture field at all", () => {
    const withUndefined = generateSdl(buildArchFormValues(undefined));
    const withoutTheField = generateSdl(buildArchFormValues());

    expect(withUndefined).toBe(withoutTheField);
  });

  it("carries the architecture onto the manifest group spec a provider matches on", () => {
    const parsedYaml = yaml.load(generateSdl(buildArchFormValues("arm64")));

    const groups = getManifest(parsedYaml);

    expect(groups[0].services[0].resources?.cpu?.attributes).toEqual([{ key: "arch", value: "arm64" }]);
  });

  type ComputeYaml = { profiles: { compute: Record<string, { resources: { cpu: { units: number; attributes?: { arch: string } } } }> } };

  function buildArchFormValues(...arch: ["amd64" | "arm64" | undefined] | []): SdlBuilderFormValuesType {
    const placement: PlacementType = { id: "p-1", name: "dcloud" };
    const service = {
      id: "web-id",
      title: "web",
      image: "nginx:latest",
      profile: {
        cpu: 0.5,
        ...(arch.length ? { arch: arch[0] } : {}),
        ram: 512,
        ramUnit: "Mi",
        storage: [{ size: 512, unit: "Mi", isPersistent: false }],
        hasGpu: false,
        gpu: 0
      },
      expose: [{ port: 80, as: 80, global: true, to: [] }],
      placementId: "p-1",
      pricing: { amount: 1000, denom: "uakt" },
      count: 1
    } as ServiceType;

    return { placements: [placement], services: [service] } as SdlBuilderFormValuesType;
  }
});
