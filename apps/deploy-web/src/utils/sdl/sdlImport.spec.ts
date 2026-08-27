import yaml from "js-yaml";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

import { SdlBuilderFormValuesSchema } from "@src/types/sdlBuilder/sdlBuilder";
import { defaultServiceWithPlacement } from "./data";
import { buildCommand, generateSdl } from "./sdlGenerator";
import { importSimpleSdl, parseSvcCommand } from "./sdlImport";
import { validateGeneratedSdl } from "./validateGeneratedSdl";

describe("sdlImport", () => {
  describe("parseSvcCommand", () => {
    it("returns empty string if command is not provided", () => {
      expect(parseSvcCommand()).toEqual("");
    });

    it("returns empty string if command is empty string", () => {
      expect(parseSvcCommand("")).toEqual("");
    });

    it("returns empty string if command is empty array", () => {
      expect(parseSvcCommand([])).toEqual("");
    });

    it("returns command as string if command is string", () => {
      expect(parseSvcCommand("echo 'foo'")).toEqual("echo 'foo'");
    });

    it("returns command as string if command is array of string", () => {
      expect(parseSvcCommand(["echo", "foo"])).toEqual("echo\nfoo");
    });

    it("returns command as string if command is array of string, drops empty lines", () => {
      expect(parseSvcCommand(["echo", "", "foo"])).toEqual("echo\nfoo");
    });

    it("preserves a leading sh -c instead of stripping it", () => {
      expect(parseSvcCommand(["sh", "-c", "echo 'foo'"])).toEqual("sh\n-c\necho 'foo'");
    });

    it("joins every command element with a newline", () => {
      expect(parseSvcCommand(["sh", "-c", "echo 'foo'", "echo 'bar'"])).toEqual("sh\n-c\necho 'foo'\necho 'bar'");
    });

    it("joins every command element with a newline, dropping empty lines", () => {
      expect(parseSvcCommand(["sh", "-c", "echo 'foo'", "", "echo 'bar'"])).toEqual("sh\n-c\necho 'foo'\necho 'bar'");
    });

    it("preserves falsy scalar tokens parsed from unquoted YAML values", () => {
      expect(parseSvcCommand(["--retries", 0, "done"])).toEqual("--retries\n0\ndone");
      expect(parseSvcCommand(["--verbose", false])).toEqual("--verbose\nfalse");
    });
  });

  describe("importSimpleSdl", () => {
    it("returns services in the same order as in the SDL YAML", () => {
      const yml = fs.readFileSync(path.resolve(__dirname, "../../../tests/mocks/two-services-sdl.yml"), "utf8");

      const { services } = importSimpleSdl(yml);

      expect(services.map(service => service.title)).toEqual(["web", "service-2"]);
    });

    it("produces a deduplicated placements[] array when multiple services share a placement", () => {
      const yml = fs.readFileSync(path.resolve(__dirname, "../../../tests/mocks/two-services-sdl.yml"), "utf8");

      const { placements, services } = importSimpleSdl(yml);

      expect(placements).toHaveLength(1);
      expect(placements[0].name).toBe("dcloud");
      expect(services.every(service => service.placementId === placements[0].id)).toBe(true);
    });

    it("gives each service its own placement when placementPerService is set", () => {
      const yml = fs.readFileSync(path.resolve(__dirname, "../../../tests/mocks/two-services-sdl.yml"), "utf8");

      const { placements, services } = importSimpleSdl(yml, { placementPerService: true });

      expect(placements).toHaveLength(2);
      expect(placements.every(placement => placement.name === "dcloud")).toBe(true);
      expect(services.map(service => service.placementId)).toEqual([placements[0].id, placements[1].id]);
      expect(new Set(services.map(service => service.placementId)).size).toBe(2);
    });

    it("lifts location-region attribute onto placement.region", () => {
      const yml = [
        "version: '2.0'",
        "services:",
        "  web:",
        "    image: nginx:1.0",
        "    expose:",
        "      - port: 80",
        "        as: 80",
        "        to:",
        "          - global: true",
        "profiles:",
        "  compute:",
        "    web:",
        "      resources:",
        "        cpu:",
        "          units: 0.5",
        "        memory:",
        "          size: 512Mi",
        "        storage:",
        "          - size: 512Mi",
        "  placement:",
        "    dcloud:",
        "      attributes:",
        "        location-region: us-west",
        "      pricing:",
        "        web:",
        "          denom: uact",
        "          amount: 1000",
        "deployment:",
        "  web:",
        "    dcloud:",
        "      profile: web",
        "      count: 1"
      ].join("\n");

      const { placements } = importSimpleSdl(yml);

      expect(placements[0].regions).toEqual(["us-west"]);
      expect(placements[0].attributes?.some(a => a.key === "location-region")).toBe(false);
    });

    it("picks no region for a placement without a location-region attribute", () => {
      const yml = fs.readFileSync(path.resolve(__dirname, "../../../tests/mocks/two-services-sdl.yml"), "utf8");

      const { placements } = importSimpleSdl(yml);

      expect(placements.map(placement => placement.regions)).toEqual(placements.map(() => []));
    });

    it("lifts pricing onto each service", () => {
      const yml = fs.readFileSync(path.resolve(__dirname, "../../../tests/mocks/two-services-sdl.yml"), "utf8");

      const { services } = importSimpleSdl(yml);

      expect(services[0].pricing).toEqual({ amount: 1000, denom: "uact" });
      expect(services[1].pricing).toEqual({ amount: 100000, denom: "uact" });
    });

    it("imports a reserved SSH_PUBKEY env var as a managed entry (id equals key) so the schema exempts it", () => {
      const yml = sshPubKeySdl("ssh-rsa AAAAimported");

      const { services } = importSimpleSdl(yml);

      const sshEnv = services[0].env?.find(e => e.key === "SSH_PUBKEY");
      expect(sshEnv).toMatchObject({ id: "SSH_PUBKEY", key: "SSH_PUBKEY", value: "ssh-rsa AAAAimported" });
    });

    it("validates a deployment imported with an SSH_PUBKEY env var without flagging the reserved key", () => {
      const values = importSimpleSdl(sshPubKeySdl("ssh-rsa AAAAimported"));

      const result = SdlBuilderFormValuesSchema.safeParse(values);

      const envIssue = result.success ? undefined : result.error.issues.find(issue => issue.message.includes("reserved variable name"));
      expect(envIssue).toBeUndefined();
    });

    it("preserves env values that contain '=' instead of truncating at the first one", () => {
      const yml = envSdl(["DB_URL=postgres://u:p@h/db?a=1&b=2", "TOKEN=YWJjZGVm=="]);

      const { services } = importSimpleSdl(yml);

      expect(services[0].env).toContainEqual(expect.objectContaining({ key: "DB_URL", value: "postgres://u:p@h/db?a=1&b=2" }));
      expect(services[0].env).toContainEqual(expect.objectContaining({ key: "TOKEN", value: "YWJjZGVm==" }));
    });

    it("imports an env entry whose value is a secret reference as a secret, keeping the reference as its value", () => {
      const yml = envSdl(["API_KEY=ac-secret://API_KEY", "PORT=8080"]);

      const { services } = importSimpleSdl(yml);

      expect(services[0].env).toContainEqual(expect.objectContaining({ key: "API_KEY", value: "ac-secret://API_KEY", isSecret: true }));
      expect(services[0].env?.find(e => e.key === "PORT")).not.toHaveProperty("isSecret");
    });

    it("leaves a reference of another kind as a plain value for the schema to refuse", () => {
      const yml = envSdl(["X=ac-vault://X"]);

      const { services } = importSimpleSdl(yml);

      expect(services[0].env?.[0]).not.toHaveProperty("isSecret");
    });

    function sshPubKeySdl(sshPubKey: string) {
      return envSdl([`SSH_PUBKEY=${sshPubKey}`]);
    }

    function envSdl(envLines: string[]) {
      return [
        "version: '2.0'",
        "services:",
        "  web:",
        "    image: nginx:1.0",
        "    env:",
        ...envLines.map(line => `      - ${line}`),
        "    expose:",
        "      - port: 80",
        "        as: 80",
        "        to:",
        "          - global: true",
        "profiles:",
        "  compute:",
        "    web:",
        "      resources:",
        "        cpu:",
        "          units: 0.5",
        "        memory:",
        "          size: 512Mi",
        "        storage:",
        "          - size: 512Mi",
        "  placement:",
        "    dcloud:",
        "      pricing:",
        "        web:",
        "          denom: uact",
        "          amount: 1000",
        "deployment:",
        "  web:",
        "    dcloud:",
        "      profile: web",
        "      count: 1"
      ].join("\n");
    }
    it("captures params.tee onto the service model", () => {
      const { services } = importSimpleSdl(teeSdl("cpu-gpu"));

      expect(services[0].params?.tee).toBe("cpu-gpu");
    });

    it("leaves params undefined when the service has no tee param", () => {
      const yml = fs.readFileSync(path.resolve(__dirname, "../../../tests/mocks/two-services-sdl.yml"), "utf8");

      const { services } = importSimpleSdl(yml);

      expect(services[0].params).toBeUndefined();
    });

    it("imports all six http_options.proxy fields onto httpOptions.proxy in camelCase", () => {
      const { services } = importSimpleSdl(proxySdl(fullProxyYamlLines));

      expect(services[0].expose[0].httpOptions?.proxy).toEqual({
        bufferingDisable: true,
        bufferSize: 8192,
        buffersNumber: 4,
        buffersSize: 4096,
        busyBuffersSize: 16384,
        connectTimeout: 5000
      });
    });

    it("imports an empty http_options.proxy block as undefined", () => {
      const { services } = importSimpleSdl(proxySdl([]));

      expect(services[0].expose[0].httpOptions?.proxy).toBeUndefined();
    });

    it("captures an implicit gpu interconnect opt-in onto the profile model", () => {
      const { services } = importSimpleSdl(interconnectSdl("implicit"));

      expect(services[0].profile.interconnect).toEqual({});
    });

    it("captures an explicit gpu interconnect group onto the profile model", () => {
      const { services } = importSimpleSdl(interconnectSdl("explicit"));

      expect(services[0].profile.interconnect).toEqual({ group: "pair0" });
    });

    it("leaves profile.interconnect undefined when the gpu has no interconnect attribute", () => {
      const { services } = importSimpleSdl(interconnectSdl("none"));

      expect(services[0].profile.interconnect).toBeUndefined();
    });
  });

  describe("SDL roundtrip", () => {
    it("keeps the placement attributes of an SDL the user imported", () => {
      const yml = fs
        .readFileSync(path.resolve(__dirname, "../../../tests/mocks/two-services-sdl.yml"), "utf8")
        .replace('        console/trials: "true"', '        console/trials: "true"\n        host: akash');

      const regenerated = generateSdl(importSimpleSdl(yml));
      const parsed = yaml.load(regenerated) as { profiles: { placement: Record<string, { attributes?: Record<string, string> }> } };

      expect(parsed.profiles.placement.dcloud.attributes).toEqual({ "console/trials": "true", host: "akash" });
    });

    it("preserves params.tee when importing then regenerating the SDL", () => {
      const regenerated = generateSdl(importSimpleSdl(teeSdl("cpu")));
      const parsed = yaml.load(regenerated) as { services: Record<string, { params?: { tee?: string } }> };

      expect(parsed.services.web.params?.tee).toBe("cpu");
    });

    it("preserves an implicit gpu interconnect opt-in when importing then regenerating the SDL", () => {
      const regenerated = generateSdl(importSimpleSdl(interconnectSdl("implicit")));
      const gpu = gpuOf(regenerated);

      expect(gpu.attributes.interconnect).toEqual([]);
    });

    it("preserves an explicit gpu interconnect group when importing then regenerating the SDL", () => {
      const regenerated = generateSdl(importSimpleSdl(interconnectSdl("explicit")));
      const gpu = gpuOf(regenerated);

      expect(gpu.attributes.interconnect).toEqual({ group: "pair0" });
    });

    it("preserves an explicitly empty gpu interconnect group when importing then regenerating the SDL", () => {
      const regenerated = generateSdl(importSimpleSdl(interconnectSdl("explicit-empty")));
      const gpu = gpuOf(regenerated);

      expect(gpu.attributes.interconnect).toEqual({ group: "" });
    });

    it("preserves the interconnect placement capability and fabric pin through the round-trip", () => {
      const regenerated = generateSdl(importSimpleSdl(interconnectSdl("explicit", { fabric: "infiniband" })));
      const parsed = yaml.load(regenerated) as { profiles: { placement: Record<string, { attributes?: Record<string, string> }> } };

      expect(parsed.profiles.placement.dcloud.attributes).toMatchObject({
        "capabilities/gpu-interconnect": "true",
        "capabilities/gpu-interconnect/fabric/infiniband": "true"
      });
    });

    it("does not emit an interconnect attribute for a gpu service that did not opt in", () => {
      const regenerated = generateSdl(importSimpleSdl(interconnectSdl("none")));
      const gpu = gpuOf(regenerated);

      expect(gpu.attributes).not.toHaveProperty("interconnect");
    });

    it.each(["two-services-sdl.yml", "tini-multi-args-sdl.yml"])("imports %s, regenerates it, and produces semantically equal output", mockFile => {
      const yml = fs.readFileSync(path.resolve(__dirname, `../../../tests/mocks/${mockFile}`), "utf8");
      const formValues = importSimpleSdl(yml);
      const regenerated = generateSdl(formValues);

      const original = yaml.load(yml) as Record<string, unknown>;
      const roundtripped = yaml.load(regenerated) as Record<string, unknown>;

      expect(roundtripped).toEqual(original);
    });

    it.each([
      { command: ["bash", "-lc"], args: ["./run.sh"] },
      { command: ["sh", "-c"], args: ["echo hi"] },
      { command: ["sh", "-c", "echo foo"], args: undefined },
      { command: ["bash", "-c"], args: ["run"] },
      { command: ["/tini", "-s", "--"], args: ["bash", "-c", "mkdir -p /runpod-volume; apt update; sleep infinity;"] },
      { command: ["node"], args: ["server.js", "--port", "8080"] }
    ])("preserves command $command and args $args without forcing a shell wrapper", ({ command, args }) => {
      const formCommand = parseSvcCommand(command);
      const formArg = parseSvcCommand(args);

      const rebuiltCommand = buildCommand(formCommand.trim());
      const rebuiltArgs = formArg ? buildCommand(formArg.trim()) : undefined;

      expect(rebuiltCommand).toEqual(command);
      expect(rebuiltArgs).toEqual(args);
    });

    it("does not emit an args key when a service has a command but no args", () => {
      const yml = sdlWithCommandBlock(["    command:", "      - sh", "      - -c", "      - echo hello"]);

      const regenerated = generateSdl(importSimpleSdl(yml));
      const parsed = yaml.load(regenerated) as { services: Record<string, { command?: unknown }> };

      expect(parsed.services.web.command).toEqual(["sh", "-c", "echo hello"]);
      expect(parsed.services.web).not.toHaveProperty("args");
    });

    it("round-trips every args element through import and regenerate", () => {
      const yml = sdlWithCommandBlock([
        "    command:",
        "      - /tini",
        "      - -s",
        "      - --",
        "    args:",
        "      - bash",
        "      - -c",
        "      - mkdir -p /runpod-volume; apt update; sleep infinity;"
      ]);

      const regenerated = generateSdl(importSimpleSdl(yml));
      const parsed = yaml.load(regenerated) as { services: Record<string, { command?: string[]; args?: string[] }> };

      expect(parsed.services.web.command).toEqual(["/tini", "-s", "--"]);
      expect(parsed.services.web.args).toEqual(["bash", "-c", "mkdir -p /runpod-volume; apt update; sleep infinity;"]);
    });

    it("round-trips args when the service has no command", () => {
      const yml = sdlWithCommandBlock(["    args:", "      - --port", "      - '8080'"]);

      const regenerated = generateSdl(importSimpleSdl(yml));
      const parsed = yaml.load(regenerated) as { services: Record<string, { command?: string[]; args?: string[] }> };

      expect(parsed.services.web).not.toHaveProperty("command");
      expect(parsed.services.web.args).toEqual(["--port", "8080"]);
    });
  });
});

/** Complete single-service SDL with the given lines spliced into the `web` service block. */
const sdlWithCommandBlock = (serviceLines: string[]) =>
  [
    "version: '2.0'",
    "services:",
    "  web:",
    "    image: nginx:1.0",
    ...serviceLines,
    "    expose:",
    "      - port: 80",
    "        as: 80",
    "        to:",
    "          - global: true",
    "profiles:",
    "  compute:",
    "    web:",
    "      resources:",
    "        cpu:",
    "          units: 0.5",
    "        memory:",
    "          size: 512Mi",
    "        storage:",
    "          - size: 512Mi",
    "  placement:",
    "    dcloud:",
    "      pricing:",
    "        web:",
    "          denom: uact",
    "          amount: 1000",
    "deployment:",
    "  web:",
    "    dcloud:",
    "      profile: web",
    "      count: 1"
  ].join("\n");

const fullProxyYamlLines = [
  "            buffering_disable: true",
  "            buffer_size: 8192",
  "            buffers_number: 4",
  "            buffers_size: 4096",
  "            busy_buffers_size: 16384",
  "            connect_timeout: 5000"
];

/** Single-service SDL whose `expose[0].http_options.proxy` block holds the given lines. */
const proxySdl = (proxyLines: string[]) =>
  [
    "version: '2.0'",
    "services:",
    "  web:",
    "    image: nginx:1.0",
    "    expose:",
    "      - port: 80",
    "        as: 80",
    "        to:",
    "          - global: true",
    "        http_options:",
    "          max_body_size: 1048576",
    "          read_timeout: 60000",
    "          send_timeout: 60000",
    "          next_tries: 3",
    "          next_timeout: 60000",
    "          next_cases:",
    "            - error",
    "          proxy:",
    ...(proxyLines.length ? proxyLines : ["            {}"]),
    "profiles:",
    "  compute:",
    "    web:",
    "      resources:",
    "        cpu:",
    "          units: 0.5",
    "        memory:",
    "          size: 512Mi",
    "        storage:",
    "          - size: 512Mi",
    "  placement:",
    "    dcloud:",
    "      pricing:",
    "        web:",
    "          denom: uact",
    "          amount: 1000",
    "deployment:",
    "  web:",
    "    dcloud:",
    "      profile: web",
    "      count: 1"
  ].join("\n");

const teeSdl = (tee: "cpu" | "cpu-gpu") =>
  [
    "version: '2.1'",
    "services:",
    "  web:",
    "    image: nginx:latest",
    "    expose:",
    "      - port: 80",
    "        as: 80",
    "        to:",
    "          - global: true",
    "    params:",
    `      tee: ${tee}`,
    "profiles:",
    "  compute:",
    "    web:",
    "      resources:",
    "        cpu:",
    "          units: 0.5",
    "        memory:",
    "          size: 512Mi",
    "        storage:",
    "          - size: 512Mi",
    "  placement:",
    "    dcloud:",
    "      pricing:",
    "        web:",
    "          denom: uakt",
    "          amount: 1000",
    "deployment:",
    "  web:",
    "    dcloud:",
    "      profile: web",
    "      count: 1"
  ].join("\n");

/** Reads the generated GPU resource block for the `web` service. */
const gpuOf = (sdl: string) => {
  const parsed = yaml.load(sdl) as { profiles: { compute: Record<string, { resources: { gpu: { attributes: Record<string, unknown> } } }> } };
  return parsed.profiles.compute.web.resources.gpu;
};

const interconnectAttributeLines: Record<"implicit" | "explicit" | "explicit-empty" | "none", string[]> = {
  implicit: ["            interconnect: []"],
  explicit: ["            interconnect:", "              group: pair0"],
  "explicit-empty": ["            interconnect:", '              group: ""'],
  none: []
};

/**
 * Single GPU service SDL that opts into interconnect via `gpu.attributes.interconnect`
 * ("implicit" → `[]`, "explicit" → `{ group: pair0 }`, "explicit-empty" → `{ group: "" }`, "none" → no interconnect
 * attribute), paired with the required `capabilities/gpu-interconnect` placement attribute and an optional fabric pin.
 */
const interconnectSdl = (form: "implicit" | "explicit" | "explicit-empty" | "none", opts?: { fabric?: string }) =>
  [
    'version: "2.0"',
    "services:",
    "  web:",
    "    image: tensorflow/tensorflow:latest-gpu",
    "    expose:",
    "      - port: 8080",
    "        as: 80",
    "        to:",
    "          - global: true",
    "profiles:",
    "  compute:",
    "    web:",
    "      resources:",
    "        cpu:",
    "          units: 1",
    "        memory:",
    "          size: 2Gi",
    "        storage:",
    "          - size: 10Gi",
    "        gpu:",
    "          units: 1",
    "          attributes:",
    ...interconnectAttributeLines[form],
    "            vendor:",
    "              nvidia:",
    "                - model: a100",
    "                  ram: 80Gi",
    "                  interface: sxm",
    "  placement:",
    "    dcloud:",
    ...(form === "none"
      ? []
      : [
          "      attributes:",
          '        capabilities/gpu-interconnect: "true"',
          ...(opts?.fabric ? [`        capabilities/gpu-interconnect/fabric/${opts.fabric}: "true"`] : [])
        ]),
    "      pricing:",
    "        web:",
    "          denom: uakt",
    "          amount: 1000",
    "deployment:",
    "  web:",
    "    dcloud:",
    "      profile: web",
    "      count: 1"
  ].join("\n");

describe("importSimpleSdl endpoints", () => {
  it("round-trips an endpoint referenced by a service back into the form model", () => {
    const formValues = defaultServiceWithPlacement({ image: "nginx:latest" });
    formValues.endpoints = [{ id: "e-1", name: "endpoint-1" }];
    formValues.services[0].expose[0].ipName = "endpoint-1";
    const sdl = generateSdl(formValues);

    const imported = importSimpleSdl(sdl);

    expect(imported.endpoints?.map(endpoint => endpoint.name)).toEqual(["endpoint-1"]);
    expect(imported.services[0].expose[0].ipName).toBe("endpoint-1");
  });
});

const reclamationSdl = (minWindow: string) =>
  [
    "version: '2.0'",
    "reclamation:",
    `  min_window: ${minWindow}`,
    "services:",
    "  web:",
    "    image: nginx:latest",
    "    expose:",
    "      - port: 80",
    "        as: 80",
    "        to:",
    "          - global: true",
    "profiles:",
    "  compute:",
    "    web:",
    "      resources:",
    "        cpu:",
    "          units: 0.5",
    "        memory:",
    "          size: 512Mi",
    "        storage:",
    "          - size: 512Mi",
    "  placement:",
    "    dcloud:",
    "      pricing:",
    "        web:",
    "          denom: uakt",
    "          amount: 1000",
    "deployment:",
    "  web:",
    "    dcloud:",
    "      profile: web",
    "      count: 1"
  ].join("\n");

describe("importSimpleSdl reclamation", () => {
  it.each([["1h"], ["4h"], ["24h"], ["72h"]] as const)("imports reclamation.min_window %s into reclamationMinWindow", minWindow => {
    expect(importSimpleSdl(reclamationSdl(minWindow)).reclamationMinWindow).toBe(minWindow);
  });

  it("leaves reclamationMinWindow undefined when there is no reclamation block", () => {
    const yml = fs.readFileSync(path.resolve(__dirname, "../../../tests/mocks/two-services-sdl.yml"), "utf8");

    expect(importSimpleSdl(yml).reclamationMinWindow).toBeUndefined();
  });

  it("imports a reclamation window the dropdown does not offer", () => {
    expect(importSimpleSdl(reclamationSdl("30m")).reclamationMinWindow).toBe("30m");
  });

  it("ignores a reclamation window the SDL schema refuses", () => {
    expect(importSimpleSdl(reclamationSdl("1d")).reclamationMinWindow).toBeUndefined();
  });

  it.each([["1h"], ["24h"], ["90m"]] as const)("round-trips reclamation.min_window %s through import then regeneration", minWindow => {
    const regenerated = generateSdl(importSimpleSdl(reclamationSdl(minWindow)));
    const parsed = yaml.load(regenerated) as { reclamation?: { min_window?: string } };

    expect(parsed.reclamation).toEqual({ min_window: minWindow });
  });
});

describe("importSimpleSdl cpu architecture", () => {
  it("imports the architecture an SDL requests", () => {
    const services = importSimpleSdl(archSdl("arm64"));

    expect(services.services[0].profile.arch).toBe("arm64");
  });

  it("leaves the architecture unset when the SDL declares no cpu attributes", () => {
    const services = importSimpleSdl(archSdl(undefined));

    expect(services.services[0].profile.arch).toBeUndefined();
  });

  it.each(["amd64", "arm64"] as const)("round-trips an explicit %s without changing it", arch => {
    const regenerated = generateSdl(importSimpleSdl(archSdl(arch)));
    const parsed = yaml.load(regenerated) as { profiles: { compute: Record<string, { resources: { cpu: { attributes?: { arch: string } } } }> } };

    expect(parsed.profiles.compute.web.resources.cpu.attributes).toEqual({ arch });
  });

  it("writes no cpu attributes when round-tripping an SDL that declared none", () => {
    const regenerated = generateSdl(importSimpleSdl(archSdl(undefined)));
    const parsed = yaml.load(regenerated) as { profiles: { compute: Record<string, { resources: { cpu: { attributes?: { arch: string } } } }> } };

    expect(parsed.profiles.compute.web.resources.cpu).not.toHaveProperty("attributes");
  });

  it("rejects an architecture no provider could serve", () => {
    expect(() => importSimpleSdl(archSdl("sparc64"))).toThrow('Unsupported CPU architecture "sparc64"');
  });

  function archSdl(arch: string | undefined): string {
    const cpuAttributes = arch ? ["          attributes:", `            arch: ${arch}`] : [];
    return [
      "---",
      'version: "2.0"',
      "services:",
      "  web:",
      "    image: nginx",
      "    expose:",
      "      - port: 80",
      "        to:",
      "          - global: true",
      "profiles:",
      "  compute:",
      "    web:",
      "      resources:",
      "        cpu:",
      "          units: 0.5",
      ...cpuAttributes,
      "        memory:",
      "          size: 512Mi",
      "        storage:",
      "          - size: 512Mi",
      "  placement:",
      "    dcloud:",
      "      pricing:",
      "        web:",
      "          denom: uakt",
      "          amount: 1000",
      "deployment:",
      "  web:",
      "    dcloud:",
      "      profile: web",
      "      count: 1",
      ""
    ].join("\n");
  }
});

describe("importSimpleSdl exposed ports", () => {
  it("exposes a port that declares no `as` on its container port", () => {
    const imported = importSimpleSdl(exposeSdl({ port: 8080 }));

    expect(imported.services[0].expose[0]).toMatchObject({ port: 8080, as: 8080 });
  });

  it("keeps an explicit `as`", () => {
    const imported = importSimpleSdl(exposeSdl({ port: 8080, as: 80 }));

    expect(imported.services[0].expose[0]).toMatchObject({ port: 8080, as: 80 });
  });

  it("regenerates a port that declared no `as` on the same external port", () => {
    const regenerated = generateSdl(importSimpleSdl(exposeSdl({ port: 8080 })));

    expect(regeneratedExposeOf(regenerated)).toMatchObject({ port: 8080, as: 8080 });
  });

  it.each([
    ["udp", "udp"],
    ["UDP", "udp"],
    ["tcp", "tcp"],
    ["TCP", "tcp"]
  ] as const)("imports protocol %s as %s", (proto, expected) => {
    const imported = importSimpleSdl(exposeSdl({ port: 53, as: 53, proto }));

    expect(imported.services[0].expose[0].proto).toBe(expected);
  });

  it("imports a port that declares no protocol as http", () => {
    const imported = importSimpleSdl(exposeSdl({ port: 80, as: 80 }));

    expect(imported.services[0].expose[0].proto).toBe("http");
  });

  it("regenerates a udp port with its protocol", () => {
    const regenerated = generateSdl(importSimpleSdl(exposeSdl({ port: 53, as: 53, proto: "udp" })));

    expect(regeneratedExposeOf(regenerated).proto).toBe("udp");
  });

  function regeneratedExposeOf(sdl: string): { port: number; as?: number; proto?: string } {
    return (yaml.load(sdl) as { services: Record<string, { expose: { port: number; as?: number; proto?: string }[] }> }).services.web.expose[0];
  }

  function exposeSdl(expose: { port: number; as?: number; proto?: string }): string {
    const asLine = expose.as === undefined ? [] : [`        as: ${expose.as}`];
    const protoLine = expose.proto === undefined ? [] : [`        proto: ${expose.proto}`];
    return [
      "---",
      'version: "2.0"',
      "services:",
      "  web:",
      "    image: nginx",
      "    expose:",
      `      - port: ${expose.port}`,
      ...asLine,
      ...protoLine,
      "        to:",
      "          - global: true",
      "profiles:",
      "  compute:",
      "    web:",
      "      resources:",
      "        cpu:",
      "          units: 0.5",
      "        memory:",
      "          size: 512Mi",
      "        storage:",
      "          - size: 512Mi",
      "  placement:",
      "    dcloud:",
      "      pricing:",
      "        web:",
      "          denom: uakt",
      "          amount: 1000",
      "deployment:",
      "  web:",
      "    dcloud:",
      "      profile: web",
      "      count: 1",
      ""
    ].join("\n");
  }
});

describe("importSimpleSdl service params", () => {
  it("captures params.permissions onto the service model", () => {
    const imported = importSimpleSdl(serviceSdl({ serviceLines: ["    params:", "      permissions:", "        read:", "          - logs"] }));

    expect(imported.services[0].params).toEqual({ permissions: { read: ["logs"] } });
  });

  it("regenerates the permissions of a service that is not a log collector", () => {
    const regenerated = generateSdl(
      importSimpleSdl(serviceSdl({ serviceLines: ["    params:", "      permissions:", "        read:", "          - events"] }))
    );
    const parsed = yaml.load(regenerated) as { services: Record<string, { params?: unknown }> };

    expect(parsed.services.web.params).toEqual({ permissions: { read: ["events"] } });
  });
});

describe("importSimpleSdl command tokens", () => {
  const multiLineScript = ["    command:", "      - sh", "      - -c", "      - |", "        echo a", "        echo b"];

  it("keeps a token an SDL wrote across lines as written beside the one-per-line text", () => {
    const imported = importSimpleSdl(serviceSdl({ serviceLines: multiLineScript }));

    expect(imported.services[0].command).toMatchObject({ command: "sh\n-c\necho a\necho b\n", importedCommand: ["sh", "-c", "echo a\necho b\n"] });
  });

  it.each([['"  --verbose"'], ['"--verbose  "']])("keeps the padded argument %s as written", argument => {
    const imported = importSimpleSdl(serviceSdl({ serviceLines: ["    args:", `      - ${argument}`] }));

    expect(imported.services[0].command?.importedArg).toEqual([JSON.parse(argument)]);
  });

  it("keeps an empty argument an SDL writes to clear the image's command", () => {
    const regenerated = generateSdl(importSimpleSdl(serviceSdl({ serviceLines: ["    args:", '      - ""'] })));
    const parsed = yaml.load(regenerated) as { services: Record<string, { args?: string[] }> };

    expect(parsed.services.web.args).toEqual([""]);
  });

  it("skips a null token an SDL writes as ~", () => {
    const imported = importSimpleSdl(serviceSdl({ serviceLines: ["    args:", "      - --verbose", "      - ~"] }));

    expect(imported.services[0].command).toMatchObject({ arg: "--verbose", importedArg: undefined });
  });

  it("keeps no written tokens for a command the form holds one per line", () => {
    const imported = importSimpleSdl(serviceSdl({ serviceLines: ["    command:", "      - sh", "      - -c", "      - echo a"] }));

    expect(imported.services[0].command?.importedCommand).toBeUndefined();
  });

  it("regenerates a multi-line script unchanged", () => {
    const regenerated = generateSdl(importSimpleSdl(serviceSdl({ serviceLines: multiLineScript })));
    const parsed = yaml.load(regenerated) as { services: Record<string, { command?: string[] }> };

    expect(parsed.services.web.command).toEqual(["sh", "-c", "echo a\necho b\n"]);
  });
});

describe("importSimpleSdl http options", () => {
  it("regenerates the provider's next timeout for a port whose http options leave it out", () => {
    const sdl = serviceSdl({}).replace("        as: 80\n", "        as: 80\n        http_options:\n          max_body_size: 104857600\n");
    const parsed = yaml.load(generateSdl(importSimpleSdl(sdl))) as {
      services: Record<string, { expose: { http_options: { max_body_size: number; next_timeout: number } }[] }>;
    };

    expect(parsed.services.web.expose[0].http_options).toMatchObject({ max_body_size: 104857600, next_timeout: 0 });
  });
});

describe("importSimpleSdl resource sizes", () => {
  it("keeps the fraction of a memory size", () => {
    const imported = importSimpleSdl(serviceSdl({ memorySize: "4.75Gi" }));

    expect(imported.services[0].profile).toMatchObject({ ram: 4.75, ramUnit: "Gi" });
  });

  it("regenerates a fractional storage size unchanged", () => {
    const regenerated = generateSdl(importSimpleSdl(serviceSdl({ storageLines: ["          - size: 2.5Gi"] })));
    const parsed = yaml.load(regenerated) as { profiles: { compute: Record<string, { resources: { storage: { size: string }[] } }> } };

    expect(parsed.profiles.compute.web.resources.storage[0].size).toBe("2.5Gi");
  });
});

describe("importSimpleSdl storage order", () => {
  const volumeBeforeRootStorage = {
    serviceLines: ["    params:", "      storage:", "        data:", "          mount: /data"],
    storageLines: [
      "          - name: data",
      "            size: 10Gi",
      "            attributes:",
      "              persistent: true",
      "              class: beta2",
      "          - size: 1Gi"
    ]
  };

  it("holds the root storage first when the SDL lists a volume before it", () => {
    const imported = importSimpleSdl(serviceSdl(volumeBeforeRootStorage));

    expect(imported.services[0].profile.storage.map(storage => storage.mount)).toEqual(["", "/data"]);
  });

  it("regenerates the volume with its mount after the root storage", () => {
    const regenerated = generateSdl(importSimpleSdl(serviceSdl(volumeBeforeRootStorage)));
    const parsed = yaml.load(regenerated) as {
      services: Record<string, { params?: unknown }>;
      profiles: { compute: Record<string, { resources: { storage: unknown[] } }> };
    };

    expect(parsed.profiles.compute.web.resources.storage).toEqual([
      { size: "1Gi" },
      { name: "data", size: "10Gi", attributes: { persistent: true, class: "beta2" } }
    ]);
    expect(parsed.services.web.params).toEqual({ storage: { data: { mount: "/data", readOnly: false } } });
  });
});

describe("importSimpleSdl storage attributes", () => {
  const mountedVolume = (attributeLines: string[]) =>
    serviceSdl({
      serviceLines: ["    params:", "      storage:", "        data:", "          mount: /data"],
      storageLines: ["          - size: 1Gi", "          - name: data", "            size: 10Gi", ...attributeLines]
    });

  it("imports a volume without attributes as ephemeral with no class", () => {
    const imported = importSimpleSdl(mountedVolume([]));

    expect(imported.services[0].profile.storage[1]).toMatchObject({ name: "data", mount: "/data", isPersistent: false, type: undefined });
  });

  it("regenerates a volume without attributes without inventing any", () => {
    const sdl = mountedVolume([]);
    expect(validateGeneratedSdl(sdl)).toEqual([]);

    const regenerated = generateSdl(importSimpleSdl(sdl));

    expect(validateGeneratedSdl(regenerated)).toEqual([]);
    expect(storagesOf(regenerated)).toEqual([{ size: "1Gi" }, { name: "data", size: "10Gi" }]);
  });

  it.each([
    { attributes: { persistent: false, class: "ram" }, lines: ["            attributes:", "              persistent: false", "              class: ram"] },
    { attributes: { persistent: true, class: "beta2" }, lines: ["            attributes:", "              persistent: true", "              class: beta2"] },
    { attributes: { persistent: true, class: "beta3" }, lines: ["            attributes:", "              persistent: true"] }
  ])("regenerates a volume with attributes $attributes as a valid sdl", ({ attributes, lines }) => {
    const regenerated = generateSdl(importSimpleSdl(mountedVolume(lines)));

    expect(validateGeneratedSdl(regenerated)).toEqual([]);
    expect(storagesOf(regenerated)).toEqual([{ size: "1Gi" }, { name: "data", size: "10Gi", attributes }]);
  });

  function storagesOf(sdl: string) {
    const parsed = yaml.load(sdl) as { profiles: { compute: Record<string, { resources: { storage: unknown[] } }> } };
    return parsed.profiles.compute.web.resources.storage;
  }
});

function serviceSdl(input: { serviceLines?: string[]; storageLines?: string[]; memorySize?: string }): string {
  return [
    "---",
    'version: "2.0"',
    "services:",
    "  web:",
    "    image: nginx",
    ...(input.serviceLines ?? []),
    "    expose:",
    "      - port: 80",
    "        as: 80",
    "        to:",
    "          - global: true",
    "profiles:",
    "  compute:",
    "    web:",
    "      resources:",
    "        cpu:",
    "          units: 0.5",
    "        memory:",
    `          size: ${input.memorySize ?? "512Mi"}`,
    "        storage:",
    ...(input.storageLines ?? ["          - size: 512Mi"]),
    "  placement:",
    "    dcloud:",
    "      pricing:",
    "        web:",
    "          denom: uakt",
    "          amount: 1000",
    "deployment:",
    "  web:",
    "    dcloud:",
    "      profile: web",
    "      count: 1",
    ""
  ].join("\n");
}

describe("importSimpleSdl shapes the sdl allows", () => {
  it("imports a service whose compute profile is named apart from it", () => {
    const sdl = handWrittenSdl({ profile: "web-profile" });
    expect(validateGeneratedSdl(sdl)).toEqual([]);

    const imported = importSimpleSdl(sdl);

    expect(imported.services[0]).toMatchObject({
      title: "web",
      image: "ghcr.io/acme/app:1.2.3",
      profile: { cpu: 2, ram: 3, ramUnit: "Gi" },
      pricing: { amount: 1234, denom: "uakt" },
      count: 2
    });
  });

  it("regenerates a service whose compute profile is named apart from it as a valid sdl", () => {
    const regenerated = generateSdl(importSimpleSdl(handWrittenSdl({ profile: "web-profile" })));

    expect(validateGeneratedSdl(regenerated)).toEqual([]);
  });

  it("imports a gpu section that asks for no units and names no attributes", () => {
    const sdl = handWrittenSdl({ gpuLines: ["        gpu:", "          units: 0"] });
    expect(validateGeneratedSdl(sdl)).toEqual([]);

    const imported = importSimpleSdl(sdl);

    expect(imported.services[0]).toMatchObject({ image: "ghcr.io/acme/app:1.2.3", profile: { gpu: 0, gpuModels: [] } });
  });

  it("imports a port exposed to nothing as private", () => {
    const sdl = handWrittenSdl({ exposeToLines: [] });
    expect(validateGeneratedSdl(sdl)).toEqual([]);

    const imported = importSimpleSdl(sdl);

    expect(imported.services[0].image).toBe("ghcr.io/acme/app:1.2.3");
    expect(imported.services[0].expose[0]).toMatchObject({ port: 80, global: false, to: [] });
  });

  it("rejects a deployment naming a compute profile the sdl does not define", () => {
    const sdl = handWrittenSdl({ profile: "web-profile" }).replace("      profile: web-profile", "      profile: missing");

    expect(() => importSimpleSdl(sdl)).toThrow(
      expect.objectContaining({ name: "CustomValidationError", message: 'Unable to find compute profile "missing" for service "web"' })
    );
  });

  it("keeps the services a port is exposed to beside its global exposure", () => {
    const imported = importSimpleSdl(handWrittenSdl({ exposeToLines: ["        to:", "          - global: true", "          - service: api"] }));

    expect(imported.services[0].expose[0]).toMatchObject({ global: true });
    expect(imported.services[0].expose[0].to).toEqual([{ id: expect.any(String), value: "api" }]);
  });

  it("keeps a service a port is exposed to when the sdl marks it explicitly not global", () => {
    const sdl = handWrittenSdl({ exposeToLines: ["        to:", "          - service: api", "            global: false"] });
    expect(validateGeneratedSdl(sdl)).toEqual([]);

    const imported = importSimpleSdl(sdl);

    expect(imported.services[0].expose[0]).toMatchObject({ global: false });
    expect(imported.services[0].expose[0].to).toEqual([{ id: expect.any(String), value: "api" }]);
  });

  it("drops a target that names no service from the services a port is exposed to", () => {
    const imported = importSimpleSdl(handWrittenSdl({ exposeToLines: ["        to:", "          - global: false"] }));

    expect(imported.services[0].expose[0]).toMatchObject({ global: false, to: [] });
  });

  it("names the compute profile it could not find pricing for", () => {
    const sdl = handWrittenSdl({ profile: "web-profile" }).replace("        web-profile:\n          denom", "        other:\n          denom");

    expect(() => importSimpleSdl(sdl)).toThrow(
      expect.objectContaining({
        name: "CustomValidationError",
        message: 'Unable to find pricing for compute profile "web-profile" (used by service "web") in placement "dcloud"'
      })
    );
  });

  it("reads a service deployed to several placements from the first one by name", () => {
    const sdl = handWrittenSdl({ profile: "web-profile" })
      .replace("  placement:\n", "  placement:\n    west:\n      pricing:\n        web-profile:\n          denom: uakt\n          amount: 99\n")
      .replace("deployment:\n  web:\n", "deployment:\n  web:\n    west:\n      profile: web-profile\n      count: 5\n");

    const imported = importSimpleSdl(sdl);

    expect(imported.placements.map(placement => placement.name)).toEqual(["dcloud"]);
    expect(imported.services[0]).toMatchObject({ pricing: { amount: 1234 }, count: 2 });
  });

  it("rejects a placement that prices nothing", () => {
    const sdl = handWrittenSdl({}).replace(/ {6}pricing:\n {8}web:\n {10}denom: uakt\n {10}amount: 1234\n/, "      attributes:\n        tier: community\n");

    expect(() => importSimpleSdl(sdl)).toThrow(expect.objectContaining({ name: "CustomValidationError" }));
  });

  function handWrittenSdl(input: { profile?: string; gpuLines?: string[]; exposeToLines?: string[] }): string {
    const profile = input.profile ?? "web";
    return [
      "---",
      'version: "2.0"',
      "services:",
      "  web:",
      "    image: ghcr.io/acme/app:1.2.3",
      "    expose:",
      "      - port: 80",
      "        as: 80",
      ...(input.exposeToLines ?? ["        to:", "          - global: true"]),
      "profiles:",
      "  compute:",
      `    ${profile}:`,
      "      resources:",
      "        cpu:",
      "          units: 2",
      "        memory:",
      "          size: 3Gi",
      "        storage:",
      "          - size: 1Gi",
      ...(input.gpuLines ?? []),
      "  placement:",
      "    dcloud:",
      "      pricing:",
      `        ${profile}:`,
      "          denom: uakt",
      "          amount: 1234",
      "deployment:",
      "  web:",
      "    dcloud:",
      `      profile: ${profile}`,
      "      count: 2",
      ""
    ].join("\n");
  }
});

describe("importSimpleSdl verification", () => {
  it("imports and regenerates the complete verification requirement independently of signedBy", () => {
    const yml = placementRequirementSdl([
      "      signedBy:",
      "        anyOf:",
      "          - akash1legacy",
      "      verification:",
      "        min_tier: 3",
      "        capabilities:",
      "          - persistent_storage",
      "          - bare_metal",
      "        auditors:",
      "          - akash1auditor1",
      "          - akash1auditor2",
      "        auditor_mode: all",
      "        min_auditor_count: 2"
    ]);

    const imported = importSimpleSdl(yml);
    expect(SdlBuilderFormValuesSchema.safeParse(imported).success).toBe(true);
    expect(imported.placements[0]).toMatchObject({
      signedBy: { anyOf: [{ value: "akash1legacy" }], allOf: [] },
      verification: {
        minTier: 3,
        capabilities: ["persistent_storage", "bare_metal"],
        auditors: [{ value: "akash1auditor1" }, { value: "akash1auditor2" }],
        auditorMode: "all",
        minAuditorCount: 2
      }
    });

    const parsed = yaml.load(generateSdl(imported)) as {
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

  it("leaves verification absent when the SDL has no requirement", () => {
    const imported = importSimpleSdl(placementRequirementSdl([]));

    expect(imported.placements[0].verification).toBeUndefined();
    const parsed = yaml.load(generateSdl(imported)) as {
      profiles: { placement: Record<string, { verification?: unknown }> };
    };
    expect(parsed.profiles.placement.dcloud.verification).toBeUndefined();
  });

  it("leaves invalid verification values to the form schema validation boundary", () => {
    const imported = importSimpleSdl(
      placementRequirementSdl(["      verification:", "        min_tier: 5", "        capabilities:", "          - unknown_capability"])
    );

    const result = SdlBuilderFormValuesSchema.safeParse(imported);

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: ["placements", 0, "verification", "minTier"] }),
        expect.objectContaining({ path: ["placements", 0, "verification", "capabilities", 0] })
      ])
    );
  });

  it.each(["any", "all"])("collapses a vacuous tier-zero verification block with auditor mode %s", auditorMode => {
    const imported = importSimpleSdl(
      placementRequirementSdl([
        "      verification:",
        "        min_tier: 0",
        "        capabilities: []",
        "        auditors: []",
        `        auditor_mode: ${auditorMode}`,
        "        min_auditor_count: 0"
      ])
    );

    expect(imported.placements[0].verification).toBeUndefined();
    const parsed = yaml.load(generateSdl(imported)) as {
      profiles: { placement: Record<string, { verification?: unknown }> };
    };
    expect(parsed.profiles.placement.dcloud.verification).toBeUndefined();
  });
});

const placementRequirementSdl = (placementLines: string[]) =>
  [
    "version: '2.0'",
    "services:",
    "  web:",
    "    image: nginx:latest",
    "    expose:",
    "      - port: 80",
    "        as: 80",
    "        to:",
    "          - global: true",
    "profiles:",
    "  compute:",
    "    web:",
    "      resources:",
    "        cpu:",
    "          units: 0.5",
    "        memory:",
    "          size: 512Mi",
    "        storage:",
    "          - size: 512Mi",
    "  placement:",
    "    dcloud:",
    ...placementLines,
    "      pricing:",
    "        web:",
    "          denom: uakt",
    "          amount: 1000",
    "deployment:",
    "  web:",
    "    dcloud:",
    "      profile: web",
    "      count: 1"
  ].join("\n");
