import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";

import type { BillingConfig } from "@src/billing/providers";
import type { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import type { DenomExchangeService } from "@src/chain/services/denom-exchange/denom-exchange.service";
import type { CreateLogger } from "@src/core";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { MAX_SUBMITTED_SDL_LENGTH } from "@src/deployment/config/sdl.config";
import { BlockedGpuService } from "@src/deployment/services/blocked-gpu/blocked-gpu.service";
import { SdlReferenceService } from "@src/deployment/services/sdl-reference/sdl-reference.service";
import { SdlService } from "./sdl.service";

import { mockConfigService } from "@test/mocks/config-service.mock";

const VALID_SDL = `
version: "2.0"
services:
  web:
    image: nginx
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 0.5
        memory:
          size: 512Mi
        storage:
          size: 1Gi
  placement:
    westcoast:
      pricing:
        web:
          denom: uakt
          amount: 1000
deployment:
  web:
    westcoast:
      profile: web
      count: 1
`;

const SDL_WITH_ALIASED_PRICE = `
version: "2.0"
services:
  web:
    image: nginx
    expose:
      - port: 80
        as: 80
        to:
          - global: true
  api:
    image: nginx
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 0.5
        memory:
          size: 512Mi
        storage:
          size: 1Gi
    api:
      resources:
        cpu:
          units: 0.5
        memory:
          size: 512Mi
        storage:
          size: 1Gi
  placement:
    westcoast:
      pricing:
        web: &price
          denom: uakt
          amount: 1000
        api: *price
deployment:
  web:
    westcoast:
      profile: web
      count: 1
  api:
    westcoast:
      profile: api
      count: 1
`;

const SDL_WITH_RESOURCES = (cpuUnits: number, memorySize: string) => `
version: "2.0"
services:
  web:
    image: nginx
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: ${cpuUnits}
        memory:
          size: ${memorySize}
        storage:
          size: 1Gi
  placement:
    westcoast:
      pricing:
        web:
          denom: uakt
          amount: 1000
deployment:
  web:
    westcoast:
      profile: web
      count: 1
`;

const MULTI_PLACEMENT_SDL = `
version: "2.0"
services:
  web:
    image: nginx
    expose:
      - port: 80
        as: 80
        to:
          - global: true
  api:
    image: nginx
    expose:
      - port: 3000
        as: 3000
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 0.5
        memory:
          size: 512Mi
        storage:
          size: 1Gi
    api:
      resources:
        cpu:
          units: 0.5
        memory:
          size: 512Mi
        storage:
          size: 1Gi
  placement:
    westcoast:
      pricing:
        web:
          denom: uakt
          amount: 1000
    eastcoast:
      pricing:
        api:
          denom: uakt
          amount: 1000
deployment:
  web:
    westcoast:
      profile: web
      count: 1
  api:
    eastcoast:
      profile: api
      count: 1
`;

const SDL_WITH_AUDITOR = (auditor: string) => `
version: "2.0"
services:
  web:
    image: nginx
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 0.5
        memory:
          size: 512Mi
        storage:
          size: 1Gi
  placement:
    westcoast:
      signedBy:
        anyOf:
          - ${auditor}
      pricing:
        web:
          denom: uakt
          amount: 1000
deployment:
  web:
    westcoast:
      profile: web
      count: 1
`;

const SDL_WITH_ALLOF = (allOf: string) => `
version: "2.0"
services:
  web:
    image: nginx
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 0.5
        memory:
          size: 512Mi
        storage:
          size: 1Gi
  placement:
    westcoast:
      signedBy:
        allOf:
          - ${allOf}
      pricing:
        web:
          denom: uakt
          amount: 1000
deployment:
  web:
    westcoast:
      profile: web
      count: 1
`;

const SDL_WITH_GPU = (vendor: string, model: string) => `
version: "2.0"
services:
  web:
    image: nginx
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 0.5
        memory:
          size: 512Mi
        storage:
          size: 1Gi
        gpu:
          units: 1
          attributes:
            vendor:
              ${vendor}:
                - model: ${model}
  placement:
    westcoast:
      pricing:
        web:
          denom: uakt
          amount: 1000
deployment:
  web:
    westcoast:
      profile: web
      count: 1
`;

const SDL_WITH_LARGE_GPU = SDL_WITH_GPU("nvidia", "rtx-4090").replace("units: 0.5\n", "units: 16\n").replace("size: 512Mi\n", "size: 64Gi\n");

const SDL_WITH_NVIDIA_GPUS = (...models: string[]) =>
  SDL_WITH_GPU("nvidia", models[0]).replace(`                - model: ${models[0]}\n`, models.map(model => `                - ${model}\n`).join(""));

const SDL_WITH_GPU_INTERCONNECT = (interconnect: string) => `
version: "2.0"
services:
  web:
    image: nginx
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 0.5
        memory:
          size: 512Mi
        storage:
          size: 1Gi
        gpu:
          units: 1
          attributes:
            interconnect: ${interconnect}
            vendor:
              nvidia:
                - model: rtx-4090
  placement:
    westcoast:
      attributes:
        capabilities/gpu-interconnect: "true"
      pricing:
        web:
          denom: uakt
          amount: 1000
deployment:
  web:
    westcoast:
      profile: web
      count: 2
`;

const SDL_WITH_VARS = `
version: "2.0"
services:
  web:
    image: nginx
    env:
      - GITHUB_PAT=\${GITHUB_PAT}
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 0.5
        memory:
          size: 512Mi
        storage:
          size: 1Gi
  placement:
    westcoast:
      pricing:
        web:
          denom: uakt
          amount: 1000
deployment:
  web:
    westcoast:
      profile: web
      count: 1
`;

const SDL_SHARING_ONE_ENV_ACROSS_SERVICES = `version: "2.0"
services:
  s0:
    image: nginx
    env: &shared
${Array.from({ length: 300 }, (_, index) => `      - KEY_${index}=value`).join("\n")}
${Array.from({ length: 299 }, (_, index) => `  s${index + 1}:\n    image: nginx\n    env: *shared`).join("\n")}
`;

const SDL_WITH_ENV = (entry: string) => VALID_SDL.replace("    expose:", `    env:\n      - "${entry}"\n    expose:`);

const SDL_WITH_CREDENTIALS = (username: string, password: string) =>
  VALID_SDL.replace(
    "    expose:",
    `    credentials:\n      host: registry.example.test\n      username: "${username}"\n      password: "${password}"\n    expose:`
  );

const SDL_WITH_TEE = (tee: string) => `
version: "2.0"
services:
  web:
    image: nginx
    params:
      tee: ${tee}
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 0.5
        memory:
          size: 512Mi
        storage:
          size: 1Gi
  placement:
    westcoast:
      pricing:
        web:
          denom: uakt
          amount: 1000
deployment:
  web:
    westcoast:
      profile: web
      count: 1
`;

const SDL_WITH_TEE_AND_GPU = (tee: string) => `
version: "2.0"
services:
  web:
    image: nginx
    params:
      tee: ${tee}
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 0.5
        memory:
          size: 512Mi
        storage:
          size: 1Gi
        gpu:
          units: 1
          attributes:
            vendor:
              nvidia:
                - model: h100
  placement:
    westcoast:
      pricing:
        web:
          denom: uakt
          amount: 1000
deployment:
  web:
    westcoast:
      profile: web
      count: 1
`;

const SDL_DEPLOYING_AN_UNDECLARED_SERVICE = `${VALID_SDL}  ghost:\n    westcoast:\n      profile: web\n      count: 1\n`;

const WESTCOAST_PLACEMENT = "    westcoast:\n      pricing:\n        web:\n          denom: uakt\n          amount: 1000\n";

const AUDITOR = "akash1365yvmc4s7awdyj3n2sav7xfx76adc6dnmlx63";

const OTHER_AUDITOR = "akash1another7awdyj3n2sav7xfx76adc6dnmlx64";

describe(SdlService.name, () => {
  describe("generateManifest", () => {
    it("rejects a memory size given without a unit instead of throwing", async () => {
      const { result } = await setup({ sdl: VALID_SDL.replace("size: 512Mi", 'size: "1073741824"') });

      expect(result).toEqual({
        ok: false,
        value: [
          {
            schemaPath: "",
            instancePath: "/profiles/compute",
            keyword: "size",
            params: {},
            message: 'memory or storage size "1073741824" must be a number with a unit, such as 512Mi or 1Gi'
          }
        ]
      });
    });

    it("rejects a storage size given without a unit instead of throwing", async () => {
      const { result } = await setup({ sdl: VALID_SDL.replace("size: 1Gi", 'size: "1073741824"') });

      expect(result).toEqual({
        ok: false,
        value: [
          {
            schemaPath: "",
            instancePath: "/profiles/compute",
            keyword: "size",
            params: {},
            message: 'memory or storage size "1073741824" must be a number with a unit, such as 512Mi or 1Gi'
          }
        ]
      });
    });

    it("builds a storage size given with a unit into the bytes it names", async () => {
      const { result } = await setup({ sdl: VALID_SDL });

      const [storage] = getGroupSpec(result, "westcoast").resources[0].resource!.storage;
      expect(storage.quantity?.val).toBe(1073741824n);
    });

    it("rejects gpu units the manifest cannot carry in the manifest generator's own words instead of throwing", async () => {
      const { result } = await setup({ sdl: SDL_WITH_GPU("nvidia", "rtx-4090").replace("units: 1\n", "units: 1.5\n") });

      expect(result).toEqual({
        ok: false,
        value: [{ schemaPath: "", instancePath: "", keyword: "manifest", params: {}, message: expect.stringContaining("1.5") }]
      });
    });

    it("rejects a deployment of a service the sdl does not declare instead of failing once the manifest is read", async () => {
      const { result } = await setup({ sdl: SDL_DEPLOYING_AN_UNDECLARED_SERVICE });

      expect(result).toMatchObject({ ok: false, value: [expect.objectContaining({ keyword: "manifest", message: expect.any(String) })] });
    });

    it("lets a placement given as a plain value reach the manifest generator's refusal instead of failing while adding auditors", async () => {
      const { result } = await setup({ sdl: VALID_SDL.replace(WESTCOAST_PLACEMENT, "    westcoast: anywhere\n"), allowedAuditors: [AUDITOR] });

      expect(result).toMatchObject({ ok: false, value: [expect.objectContaining({ instancePath: "/profiles/placement/westcoast" })] });
    });

    it("lets a placement given no value reach the manifest generator's refusal instead of failing while adding auditors", async () => {
      const { result } = await setup({ sdl: VALID_SDL.replace(WESTCOAST_PLACEMENT, "    westcoast:\n"), allowedAuditors: [AUDITOR] });

      expect(result).toMatchObject({ ok: false, value: [expect.objectContaining({ instancePath: "/profiles/placement/westcoast" })] });
    });

    it("lets a signedBy given as a plain value reach the manifest generator's refusal instead of failing while adding auditors", async () => {
      const sdl = SDL_WITH_AUDITOR(OTHER_AUDITOR).replace(
        `      signedBy:\n        anyOf:\n          - ${OTHER_AUDITOR}\n`,
        `      signedBy: ${OTHER_AUDITOR}\n`
      );

      const { result } = await setup({ sdl, allowedAuditors: [AUDITOR] });

      expect(result).toMatchObject({ ok: false, value: [expect.objectContaining({ instancePath: "/profiles/placement/westcoast/signedBy" })] });
    });

    it("lets an anyOf given as a plain value reach the manifest generator's refusal instead of failing while adding auditors", async () => {
      const sdl = SDL_WITH_AUDITOR(OTHER_AUDITOR).replace(`        anyOf:\n          - ${OTHER_AUDITOR}\n`, `        anyOf: ${OTHER_AUDITOR}\n`);

      const { result } = await setup({ sdl, allowedAuditors: [AUDITOR] });

      expect(result).toMatchObject({ ok: false, value: [expect.objectContaining({ instancePath: "/profiles/placement/westcoast/signedBy/anyOf" })] });
    });

    it("parses SDL containing template variables without throwing", async () => {
      const { result } = await setup({ sdl: SDL_WITH_VARS });

      expect(result.ok).toBe(true);
    });

    it("adds auditor to signedBy anyOf when not present", async () => {
      const auditor = "akash1365yvmc4s7awdyj3n2sav7xfx76adc6dnmlx63";
      const { result } = await setup({ sdl: VALID_SDL, allowedAuditors: [auditor] });

      expect(result.ok).toBe(true);
      expect(getSignedBy(result, "westcoast").anyOf).toContain(auditor);
    });

    it("does not duplicate auditor if already present in anyOf", async () => {
      const auditor = "akash1365yvmc4s7awdyj3n2sav7xfx76adc6dnmlx63";
      const { result } = await setup({ sdl: SDL_WITH_AUDITOR(auditor), allowedAuditors: [auditor] });

      expect(result.ok).toBe(true);
      const anyOfCount = getSignedBy(result, "westcoast").anyOf.filter((a: string) => a === auditor).length;
      expect(anyOfCount).toBe(1);
    });

    it("adds multiple auditors to signedBy anyOf", async () => {
      const auditor1 = "akash1365yvmc4s7awdyj3n2sav7xfx76adc6dnmlx63";
      const auditor2 = "akash1another7awdyj3n2sav7xfx76adc6dnmlx64";
      const { result } = await setup({ sdl: VALID_SDL, allowedAuditors: [auditor1, auditor2] });

      expect(result.ok).toBe(true);
      const anyOf = getSignedBy(result, "westcoast").anyOf;
      expect(anyOf).toContain(auditor1);
      expect(anyOf).toContain(auditor2);
    });

    it("preserves existing signedBy allOf when adding anyOf", async () => {
      const auditor = "akash1365yvmc4s7awdyj3n2sav7xfx76adc6dnmlx63";
      const existingAllOf = "akash1existingauditor";
      const { result } = await setup({ sdl: SDL_WITH_ALLOF(existingAllOf), allowedAuditors: [auditor] });

      expect(result.ok).toBe(true);
      const signedBy = getSignedBy(result, "westcoast");
      expect(signedBy.anyOf).toContain(auditor);
      expect(signedBy.allOf).toContain(existingAllOf);
    });

    it("applies auditor requirement to all placement profiles", async () => {
      const auditor = "akash1365yvmc4s7awdyj3n2sav7xfx76adc6dnmlx63";
      const { result } = await setup({ sdl: MULTI_PLACEMENT_SDL, allowedAuditors: [auditor] });

      expect(result.ok).toBe(true);
      expect(getSignedBy(result, "westcoast").anyOf).toContain(auditor);
      expect(getSignedBy(result, "eastcoast").anyOf).toContain(auditor);
    });

    it("converts the price ceiling at the akt price when deploymentGrantDenom differs from uakt", async () => {
      const { result } = await setup({ sdl: VALID_SDL, deploymentGrantDenom: "uact", aktToUsdRate: 0.325 });

      expect(result.ok).toBe(true);
      expect(getPrice(result, "westcoast")).toMatchObject({ denom: "uact", amount: "325" });
    });

    it("converts a price shared through a yaml alias exactly once", async () => {
      const { result, denomExchangeService } = await setup({ sdl: SDL_WITH_ALIASED_PRICE, deploymentGrantDenom: "uact", aktToUsdRate: 0.325 });

      expect(result.ok).toBe(true);
      expect(getGroupSpec(result, "westcoast").resources.map(resource => resource.price)).toMatchObject([
        { denom: "uact", amount: "325" },
        { denom: "uact", amount: "325" }
      ]);
      expect(denomExchangeService.getExchangeRateToUSD).toHaveBeenCalledTimes(1);
    });

    it("does not replace denom or look up a rate when deploymentGrantDenom is uakt", async () => {
      const { result, denomExchangeService } = await setup({ sdl: VALID_SDL, deploymentGrantDenom: "uakt" });

      expect(result.ok).toBe(true);
      expect(getPrice(result, "westcoast")).toMatchObject({ denom: "uakt", amount: "1000" });
      expect(denomExchangeService.getExchangeRateToUSD).not.toHaveBeenCalled();
    });

    it("rejects an sdl priced in a denom the grant cannot restate", async () => {
      const { result } = await setup({ sdl: VALID_SDL.replace("denom: uakt", "denom: uatom"), deploymentGrantDenom: "uact" });

      expect(result).toMatchObject({
        ok: false,
        value: [expect.objectContaining({ message: expect.stringContaining("should be one of: uakt, uact") })]
      });
    });

    it("rejects an sdl priced in usdc", async () => {
      const { result } = await setup({ sdl: VALID_SDL.replace("denom: uakt", "denom: uusdc"), deploymentGrantDenom: "uact" });

      expect(result).toMatchObject({
        ok: false,
        value: [expect.objectContaining({ message: expect.stringContaining("should be one of: uakt, uact") })]
      });
    });

    it("rejects the sdl when the akt price needed to convert its ceiling is unavailable", async () => {
      const { result } = await setup({ sdl: VALID_SDL, deploymentGrantDenom: "uact", aktToUsdRate: 0 });

      expect(result).toMatchObject({
        ok: false,
        value: [expect.objectContaining({ keyword: "pricing", message: expect.stringContaining("the AKT price is unavailable") })]
      });
    });

    it("rejects the sdl when the akt price lookup fails instead of throwing", async () => {
      const { result } = await setup({ sdl: VALID_SDL, deploymentGrantDenom: "uact", aktToUsdRateError: new Error("oracle and day table are both down") });

      expect(result).toMatchObject({
        ok: false,
        value: [expect.objectContaining({ keyword: "pricing", message: expect.stringContaining("the AKT price is unavailable") })]
      });
    });

    it("does not append auditors when allowedAuditors is empty", async () => {
      const { result } = await setup({ sdl: VALID_SDL, allowedAuditors: [] });

      expect(result.ok).toBe(true);
      expect(getSignedBy(result, "westcoast").anyOf).toEqual([]);
    });

    it("refuses an sdl whose anchors expand it past the largest submittable sdl before reading its references", async () => {
      const { service, sdlReferenceService } = await setup();
      const validate = vi.spyOn(sdlReferenceService, "validate");

      const result = await service.generateManifest(SDL_SHARING_ONE_ENV_ACROSS_SERVICES);

      expect(result).toEqual({
        ok: false,
        value: [
          {
            schemaPath: "",
            instancePath: "",
            keyword: "maxLength",
            params: { limit: MAX_SUBMITTED_SDL_LENGTH },
            message: `SDL is too large: its anchors expand it past the maximum of ${MAX_SUBMITTED_SDL_LENGTH} characters`
          }
        ]
      });
      expect(validate).not.toHaveBeenCalled();
    });

    it("returns error result for invalid SDL", async () => {
      const { result } = await setup({ sdl: "invalid" });

      expect(result.ok).toBeFalsy();
    });

    it("reports the reason and position of a YAML error apart from its message", async () => {
      const { result } = await setup({ sdl: "key: value\n  bad_indent: true" });

      expect(result).toMatchObject({
        ok: false,
        value: [expect.objectContaining({ keyword: "yaml", params: { reason: "bad indentation of a mapping entry", line: 2, column: 13 } })]
      });
    });

    it.each([
      ["an unknown tag", "token: !<sk_live_123456> value"],
      ["a redeclared tag handle", "%TAG !sklive! tag:a,2000:\n%TAG !sklive! tag:b,2000:\n---\na: 1"],
      ["an unidentified alias", "token: *sk_live_123456"],
      ["a malformed tag name", "token: !%sk_live v"]
    ])("reports %s without the name the SDL gave it", async (_case, sdl) => {
      const { result } = await setup({ sdl });

      expect(result).toMatchObject({
        ok: false,
        value: [expect.objectContaining({ keyword: "yaml", params: expect.objectContaining({ reason: "a tag, alias or directive could not be resolved" }) })]
      });
    });

    it("reports the reason alone for a YAML error that names no position, such as a second document", async () => {
      const { result } = await setup({ sdl: "version: '2.0'\n---\nservices: {}" });

      expect(result).toMatchObject({
        ok: false,
        value: [
          {
            keyword: "yaml",
            params: { reason: "expected a single document in the stream, but found more" },
            message: "expected a single document in the stream, but found more"
          }
        ]
      });
      expect((result as { value: { params: object }[] }).value[0].params).toEqual({ reason: "expected a single document in the stream, but found more" });
    });

    it("returns error result with message for malformed YAML", async () => {
      const { result } = await setup({ sdl: "key: value\n  bad_indent: true" });

      expect(result).toMatchObject({
        ok: false,
        value: [expect.objectContaining({ message: expect.stringContaining("bad indentation") })]
      });
    });

    it("rejects SDL that requests a blocked GPU model for trialing wallets", async () => {
      const { result } = await setup({ sdl: SDL_WITH_GPU("nvidia", "h100"), blockedGpuModels: ["nvidia/h100"], isTrialing: true });

      expect(result).toMatchObject({
        ok: false,
        value: [expect.objectContaining({ message: expect.stringContaining("Nvidia H100") })]
      });
    });

    it("does not enforce blocked GPU models for non-trialing wallets", async () => {
      const { result } = await setup({ sdl: SDL_WITH_GPU("nvidia", "h100"), blockedGpuModels: ["nvidia/h100"], isTrialing: false });

      expect(result.ok).toBe(true);
    });

    it("allows SDL that requests a non-blocked GPU model", async () => {
      const { result } = await setup({ sdl: SDL_WITH_GPU("nvidia", "rtx-4090"), blockedGpuModels: ["nvidia/h100"], isTrialing: true });

      expect(result.ok).toBe(true);
    });

    it("lets a trial SDL request any GPU, a blocked model included, when GPUs are turned off for the trial so it can get bids", async () => {
      const { result } = await setup({ sdl: SDL_WITH_GPU("nvidia", "h100"), blockedGpuModels: ["nvidia/h100"], isEveryGpuBlocked: true, isTrialing: true });

      expect(result.ok).toBe(true);
    });

    it("lets a trial SDL request the GPU interconnect when GPUs are turned off for the trial", async () => {
      const { result } = await setup({ sdl: SDL_WITH_GPU_INTERCONNECT("[]"), blockedGpuModels: ["nvidia/h100"], isEveryGpuBlocked: true, isTrialing: true });

      expect(result.ok).toBe(true);
    });

    it("leaves a GPU deployment out of the trial size cap when GPUs are turned off for the trial", async () => {
      const { result } = await setup({ sdl: SDL_WITH_LARGE_GPU, isEveryGpuBlocked: true, isTrialing: true, trialMaxCpu: 4, trialMaxMemoryGi: 16 });

      expect(result.ok).toBe(true);
    });

    it("holds a GPU deployment to the trial size cap while GPUs stay on for the trial", async () => {
      const { result } = await setup({ sdl: SDL_WITH_LARGE_GPU, isTrialing: true, trialMaxCpu: 4, trialMaxMemoryGi: 16 });

      expect(result).toMatchObject({
        ok: false,
        value: [expect.objectContaining({ keyword: "trial-resources", message: expect.stringContaining("limited to 4 CPU") })]
      });
    });

    it("holds a CPU deployment to the trial size cap when GPUs are turned off for the trial", async () => {
      const { result } = await setup({ sdl: SDL_WITH_RESOURCES(16, "24Gi"), isEveryGpuBlocked: true, isTrialing: true, trialMaxCpu: 4, trialMaxMemoryGi: 16 });

      expect(result).toMatchObject({
        ok: false,
        value: [expect.objectContaining({ keyword: "trial-resources", message: expect.stringContaining("limited to 4 CPU") })]
      });
    });

    it("allows a trial SDL without a GPU when GPUs are turned off for the trial", async () => {
      const { result } = await setup({ sdl: SDL_WITH_RESOURCES(1, "1Gi"), isEveryGpuBlocked: true, isTrialing: true });

      expect(result.ok).toBe(true);
    });

    it("allows a GPU SDL for a paying wallet when GPUs are turned off for the trial", async () => {
      const { result } = await setup({ sdl: SDL_WITH_GPU("nvidia", "rtx-4090"), isEveryGpuBlocked: true, isTrialing: false });

      expect(result.ok).toBe(true);
    });

    it("does not enforce GPU block when the configured set is empty", async () => {
      const { result } = await setup({ sdl: SDL_WITH_GPU("nvidia", "h100"), blockedGpuModels: [], isTrialing: true });

      expect(result.ok).toBe(true);
    });

    it("rejects an sdl whose gpu lists one model twice, which the chain refuses only once the create is broadcast", async () => {
      const { result } = await setup({ sdl: SDL_WITH_NVIDIA_GPUS("model: rtx3090", "model: rtx5090", "model: rtx5090") });

      expect(result).toEqual({
        ok: false,
        value: [
          {
            schemaPath: "",
            instancePath: "/profiles/compute",
            keyword: "gpu",
            params: { attribute: "vendor/nvidia/model/rtx5090" },
            message: 'GPU "vendor/nvidia/model/rtx5090" is listed more than once for the same service in group "westcoast"; list each GPU model once'
          }
        ]
      });
    });

    it("rejects an sdl whose gpu lists one model with the same memory and interface twice", async () => {
      const pinnedModel = "model: a100\n                  ram: 80Gi\n                  interface: sxm";
      const { result } = await setup({ sdl: SDL_WITH_NVIDIA_GPUS(pinnedModel, pinnedModel) });

      expect(result).toMatchObject({
        ok: false,
        value: [{ keyword: "gpu", params: { attribute: "vendor/nvidia/model/a100/ram/80Gi/interface/sxm" } }]
      });
    });

    it.each([
      { case: "both on its own and pinned to a memory size", models: ["model: rtx5090", "model: rtx5090\n                  ram: 32Gi"] },
      { case: "pinned to two memory sizes", models: ["model: rtx4090\n                  ram: 24Gi", "model: rtx4090\n                  ram: 48Gi"] },
      { case: "pinned to two interfaces", models: ["model: a100\n                  interface: pcie", "model: a100\n                  interface: sxm"] },
      {
        case: "with one memory size pinned to two interfaces",
        models: [
          "model: a100\n                  ram: 80Gi\n                  interface: pcie",
          "model: a100\n                  ram: 80Gi\n                  interface: sxm"
        ]
      }
    ])("accepts an sdl listing one gpu model $case", async ({ models }) => {
      const { result } = await setup({ sdl: SDL_WITH_NVIDIA_GPUS(...models) });

      expect(result.ok).toBe(true);
    });

    it("rejects SDL that requests an implicit GPU interconnect for trialing wallets", async () => {
      const { result } = await setup({ sdl: SDL_WITH_GPU_INTERCONNECT("[]"), blockedGpuModels: ["nvidia/h100"], isTrialing: true });

      expect(result).toMatchObject({
        ok: false,
        value: [expect.objectContaining({ message: expect.stringContaining("GPU interconnect not available on free trial") })]
      });
    });

    it("rejects SDL that requests an explicit GPU interconnect group for trialing wallets", async () => {
      const { result } = await setup({ sdl: SDL_WITH_GPU_INTERCONNECT("{ group: pair0 }"), blockedGpuModels: ["nvidia/h100"], isTrialing: true });

      expect(result).toMatchObject({
        ok: false,
        value: [expect.objectContaining({ message: expect.stringContaining("GPU interconnect not available on free trial") })]
      });
    });

    it("does not enforce the interconnect block for non-trialing wallets", async () => {
      const { result } = await setup({ sdl: SDL_WITH_GPU_INTERCONNECT("[]"), blockedGpuModels: ["nvidia/h100"], isTrialing: false });

      expect(result.ok).toBe(true);
    });

    it("allows a trialing interconnect SDL when the GPU trial restriction is inactive", async () => {
      const { result } = await setup({ sdl: SDL_WITH_GPU_INTERCONNECT("[]"), blockedGpuModels: [], isTrialing: true });

      expect(result.ok).toBe(true);
    });

    it("rejects trial SDL that exceeds the CPU cap", async () => {
      const { result } = await setup({ sdl: SDL_WITH_RESOURCES(16, "24Gi"), isTrialing: true, trialMaxCpu: 4, trialMaxMemoryGi: 32 });

      expect(result).toMatchObject({
        ok: false,
        value: [expect.objectContaining({ keyword: "trial-resources", message: expect.stringContaining("limited to 4 CPU") })]
      });
    });

    it("rejects trial SDL that exceeds the memory cap", async () => {
      const { result } = await setup({ sdl: SDL_WITH_RESOURCES(2, "24Gi"), isTrialing: true, trialMaxCpu: 4, trialMaxMemoryGi: 16 });

      expect(result).toMatchObject({
        ok: false,
        value: [expect.objectContaining({ keyword: "trial-resources", message: expect.stringContaining("limited to 16Gi of memory") })]
      });
    });

    it("allows trial SDL within the resource caps", async () => {
      const { result } = await setup({ sdl: SDL_WITH_RESOURCES(4, "16Gi"), isTrialing: true, trialMaxCpu: 4, trialMaxMemoryGi: 16 });

      expect(result.ok).toBe(true);
    });

    it("does not enforce resource caps for non-trialing wallets", async () => {
      const { result } = await setup({ sdl: SDL_WITH_RESOURCES(16, "24Gi"), isTrialing: false, trialMaxCpu: 4, trialMaxMemoryGi: 16 });

      expect(result.ok).toBe(true);
    });

    it("does not enforce resource caps when they are configured to zero", async () => {
      const { result } = await setup({ sdl: SDL_WITH_RESOURCES(16, "24Gi"), isTrialing: true, trialMaxCpu: 0, trialMaxMemoryGi: 0 });

      expect(result.ok).toBe(true);
    });

    describe("confidential compute (tee)", () => {
      it("projects a cpu tee selection into the manifest sent to the provider", async () => {
        const { result } = await setup({ sdl: SDL_WITH_TEE("cpu") });

        expect(result.ok).toBe(true);
        expect(getManifestService(result, "westcoast", "web").params?.tee).toEqual({ type: "cpu", attestation: true });
      });

      it("projects a cpu-gpu tee selection into the manifest when gpu resources are present", async () => {
        const { result } = await setup({ sdl: SDL_WITH_TEE_AND_GPU("cpu-gpu") });

        expect(result.ok).toBe(true);
        expect(getManifestService(result, "westcoast", "web").params?.tee).toEqual({ type: "cpu-gpu", attestation: true });
      });

      it("rejects a cpu-gpu tee selection without gpu resources", async () => {
        const { result } = await setup({ sdl: SDL_WITH_TEE("cpu-gpu") });

        expect(result).toMatchObject({
          ok: false,
          value: [expect.objectContaining({ message: expect.stringContaining("tee type requires gpu") })]
        });
      });

      it("leaves manifest service params untouched when no tee is selected", async () => {
        const { result } = await setup({ sdl: VALID_SDL });

        expect(result.ok).toBe(true);
        expect(getManifestService(result, "westcoast", "web").params?.tee).toBeUndefined();
      });
    });

    describe("sdl references", () => {
      it("keeps a recognized sdl reference verbatim in the manifest", async () => {
        const { result } = await setup({ sdl: SDL_WITH_ENV("TOKEN=ac-secret://TOKEN") });

        expect(result.ok).toBe(true);
        expect(getManifestService(result, "westcoast", "web").env).toEqual(["TOKEN=ac-secret://TOKEN"]);
      });

      it("rejects an unknown sdl reference kind naming the offending value", async () => {
        const { result } = await setup({ sdl: SDL_WITH_ENV("TOKEN=ac-var://TOKEN") });

        expect(result).toMatchObject({
          ok: false,
          value: [expect.objectContaining({ message: expect.stringContaining("ac-var://TOKEN") })]
        });
      });

      it("rejects a value merely beginning with the reserved prefix", async () => {
        const { result } = await setup({ sdl: SDL_WITH_ENV("MODE=ac-dc") });

        expect(result).toMatchObject({
          ok: false,
          value: [expect.objectContaining({ message: expect.stringContaining("reserved") })]
        });
      });

      it("accepts a value merely containing a reference", async () => {
        const { result } = await setup({ sdl: SDL_WITH_ENV("MODE=see ac-secret://TOKEN") });

        expect(result.ok).toBe(true);
      });

      it("keeps a recognized registry credential reference verbatim in the manifest", async () => {
        const { result } = await setup({ sdl: SDL_WITH_CREDENTIALS("ac-secret://REG_USER", "ac-secret://REG_PASS") });

        expect(result.ok).toBe(true);
        expect(getManifestService(result, "westcoast", "web").credentials).toMatchObject({
          username: "ac-secret://REG_USER",
          password: "ac-secret://REG_PASS"
        });
      });

      it("rejects a registry credential merely beginning with the reserved prefix", async () => {
        const { result } = await setup({ sdl: SDL_WITH_CREDENTIALS(faker.string.alphanumeric(10), "ac-dc-forever") });

        expect(result).toMatchObject({
          ok: false,
          value: [expect.objectContaining({ instancePath: "/services/web/credentials/password" })]
        });
      });
    });
  });

  describe("generateResolvedManifest", () => {
    it("returns a manifest carrying the resolved value", async () => {
      const { service } = await setup();

      const result = await service.generateResolvedManifest({ sdl: SDL_WITH_ENV("TOKEN=ac-secret://TOKEN"), secrets: { TOKEN: "resolved" } });

      expect(result.ok).toBe(true);
      expect(resolvedOf(result).manifest.groups[0].services[0].env).toEqual(["TOKEN=resolved"]);
    });

    it("returns a manifest carrying the resolved registry credential", async () => {
      const { service } = await setup();
      const [username, password] = [faker.string.alphanumeric(10), faker.internet.password()];

      const result = await service.generateResolvedManifest({
        sdl: SDL_WITH_CREDENTIALS("ac-secret://REG_USER", "ac-secret://REG_PASS"),
        secrets: { REG_USER: username, REG_PASS: password }
      });

      expect(result.ok).toBe(true);
      expect(resolvedOf(result).manifest.groups[0].services[0].credentials).toMatchObject({ username, password });
    });

    it("hashes an sdl with a substituted registry credential exactly as one carrying it inline", async () => {
      const { service } = await setup();
      const [username, password] = [faker.string.alphanumeric(10), faker.internet.password()];

      const substituted = await service.generateResolvedManifest({
        sdl: SDL_WITH_CREDENTIALS("ac-secret://REG_USER", "ac-secret://REG_PASS"),
        secrets: { REG_USER: username, REG_PASS: password }
      });
      const inline = await service.generateResolvedManifest({ sdl: SDL_WITH_CREDENTIALS(username, password), secrets: {} });

      expect(versionOf(substituted)).toEqual(versionOf(inline));
    });

    it("refuses a resolved registry credential the schema rejects, which the unresolved reference passed", async () => {
      const { service } = await setup();

      const result = await service.generateResolvedManifest({
        sdl: SDL_WITH_CREDENTIALS("ac-secret://REG_USER", "ac-secret://REG_PASS"),
        secrets: { REG_USER: faker.string.alphanumeric(10), REG_PASS: "short" }
      });

      expect(result.ok).toBe(false);
      expect(errorsOf(result)[0].message).toContain("at least 6 characters");
    });

    it("hashes an sdl with a substituted value exactly as one carrying that value inline", async () => {
      const { service } = await setup();

      const substituted = await service.generateResolvedManifest({ sdl: SDL_WITH_ENV("TOKEN=ac-secret://TOKEN"), secrets: { TOKEN: "resolved" } });
      const inline = await service.generateResolvedManifest({ sdl: SDL_WITH_ENV("TOKEN=resolved"), secrets: {} });

      expect(versionOf(substituted)).toEqual(versionOf(inline));
    });

    it("hashes two different resolved values differently", async () => {
      const { service } = await setup();
      const sdl = SDL_WITH_ENV("TOKEN=ac-secret://TOKEN");

      const first = await service.generateResolvedManifest({ sdl, secrets: { TOKEN: "one" } });
      const second = await service.generateResolvedManifest({ sdl, secrets: { TOKEN: "two" } });

      expect(versionOf(first)).not.toEqual(versionOf(second));
    });

    it("returns the same manifest version for the same input twice", async () => {
      const { service } = await setup();
      const sdl = SDL_WITH_ENV("TOKEN=ac-secret://TOKEN");

      const first = await service.generateResolvedManifest({ sdl, secrets: { TOKEN: "resolved" } });
      const second = await service.generateResolvedManifest({ sdl, secrets: { TOKEN: "resolved" } });

      expect(versionOf(first)).toEqual(versionOf(second));
    });

    it("returns errors rather than throwing when a reference has no value", async () => {
      const { service } = await setup();

      const result = await service.generateResolvedManifest({ sdl: SDL_WITH_ENV("TOKEN=ac-secret://TOKEN"), secrets: {} });

      expect(result.ok).toBe(false);
      expect(errorsOf(result)[0].message).toContain("ac-secret://TOKEN");
    });

    it("returns errors for an unrecognized kind", async () => {
      const { service } = await setup();

      const result = await service.generateResolvedManifest({ sdl: SDL_WITH_ENV("TOKEN=ac-var://TOKEN"), secrets: { TOKEN: "resolved" } });

      expect(errorsOf(result)[0].message).toContain("ac-var://TOKEN");
    });

    it("returns errors for an sdl that is not valid yaml", async () => {
      const { service } = await setup();

      const result = await service.generateResolvedManifest({ sdl: "services: [", secrets: {} });

      expect(result.ok).toBe(false);
    });

    it("returns the manifest generator's refusal for a storage size given without a unit instead of throwing", async () => {
      const { service } = await setup();

      const result = await service.generateResolvedManifest({ sdl: VALID_SDL.replace("size: 1Gi", 'size: "1073741824"'), secrets: {} });

      expect(errorsOf(result)).toEqual([
        expect.objectContaining({ message: 'memory or storage size "1073741824" must be a number with a unit, such as 512Mi or 1Gi' })
      ]);
    });

    it("returns errors rather than throwing for a manifest the generator fails on only once it is read", async () => {
      const { service } = await setup();

      const result = await service.generateResolvedManifest({ sdl: SDL_DEPLOYING_AN_UNDECLARED_SERVICE, secrets: {} });

      expect(errorsOf(result)).toEqual([expect.objectContaining({ keyword: "manifest" })]);
    });

    it("refuses an sdl whose anchors expand it past the largest submittable sdl before substituting anything", async () => {
      const { service, sdlReferenceService } = await setup();
      const substitute = vi.spyOn(sdlReferenceService, "substitute");

      const result = await service.generateResolvedManifest({ sdl: SDL_SHARING_ONE_ENV_ACROSS_SERVICES, secrets: {} });

      expect(errorsOf(result)).toEqual([expect.objectContaining({ keyword: "maxLength" })]);
      expect(substitute).not.toHaveBeenCalled();
    });

    it("lets a failure of its own through rather than reporting the sdl as invalid", async () => {
      const { service, sdlReferenceService } = await setup();
      const failure = new Error("secret store unreachable");
      sdlReferenceService.register({
        kind: "probe",
        resolve: () => {
          throw failure;
        }
      });

      await expect(service.generateResolvedManifest({ sdl: SDL_WITH_ENV("TOKEN=ac-probe://TOKEN"), secrets: {} })).rejects.toBe(failure);
    });
  });

  async function setup(input?: {
    sdl?: string;
    allowedAuditors?: string[];
    deploymentGrantDenom?: BillingConfig["DEPLOYMENT_GRANT_DENOM"];
    blockedGpuModels?: string[];
    isEveryGpuBlocked?: boolean;
    isTrialing?: boolean;
    trialMaxCpu?: number;
    trialMaxMemoryGi?: number;
    aktToUsdRate?: number;
    aktToUsdRateError?: Error;
  }) {
    const config = mock<BillingConfig>({
      DEPLOYMENT_GRANT_DENOM: input?.deploymentGrantDenom ?? "uakt",
      MANAGED_WALLET_LEASE_ALLOWED_AUDITORS: input?.allowedAuditors ?? [],
      MANAGED_WALLET_TRIAL_MAX_CPU: input?.trialMaxCpu ?? 0,
      MANAGED_WALLET_TRIAL_MAX_MEMORY_GI: input?.trialMaxMemoryGi ?? 0
    });

    const blockedGpuConfig = mockConfigService<BillingConfigService>({
      MANAGED_WALLET_TRIAL_BLOCKED_GPU_MODELS: input?.blockedGpuModels ?? []
    });
    const blockedGpuService = new BlockedGpuService(blockedGpuConfig, mock<FeatureFlagsService>({ isEnabled: () => input?.isEveryGpuBlocked ?? false }));
    const denomExchangeService = mock<DenomExchangeService>({
      getExchangeRateToUSD: input?.aktToUsdRateError
        ? vi.fn().mockRejectedValue(input.aktToUsdRateError)
        : vi.fn().mockResolvedValue({ price: input?.aktToUsdRate ?? 1 })
    });
    const createLogger: CreateLogger = () => mock<ReturnType<CreateLogger>>();
    const sdlReferenceService = new SdlReferenceService();
    const service = new SdlService(config, blockedGpuService, sdlReferenceService, denomExchangeService, createLogger);
    const result = await service.generateManifest(input?.sdl ?? VALID_SDL, { isTrialing: input?.isTrialing });

    return { service, result, denomExchangeService, sdlReferenceService };
  }

  function getGroupSpec(result: Awaited<ReturnType<SdlService["generateManifest"]>>, placementName: string) {
    if (!result.ok) throw new Error("Expected ok result");
    const groupSpec = result.value.groupSpecs.find(gs => gs.name === placementName);
    if (!groupSpec) throw new Error(`Placement "${placementName}" not found`);
    return groupSpec;
  }

  function getSignedBy(result: Awaited<ReturnType<SdlService["generateManifest"]>>, placementName: string) {
    return getGroupSpec(result, placementName).requirements!.signedBy!;
  }

  function getPrice(result: Awaited<ReturnType<SdlService["generateManifest"]>>, placementName: string) {
    return getGroupSpec(result, placementName).resources[0].price!;
  }

  function getManifestService(result: Awaited<ReturnType<SdlService["generateManifest"]>>, groupName: string, serviceName: string) {
    if (!result.ok) throw new Error("Expected ok result");
    const group = result.value.groups.find(g => g.name === groupName);
    if (!group) throw new Error(`Manifest group "${groupName}" not found`);
    const service = group.services.find(s => s.name === serviceName);
    if (!service) throw new Error(`Manifest service "${serviceName}" not found`);
    return service;
  }

  function resolvedOf(result: Awaited<ReturnType<SdlService["generateResolvedManifest"]>>) {
    return (result as Extract<typeof result, { ok: true }>).value;
  }

  function versionOf(result: Awaited<ReturnType<SdlService["generateResolvedManifest"]>>) {
    return resolvedOf(result).manifestVersion;
  }

  function errorsOf(result: Awaited<ReturnType<SdlService["generateResolvedManifest"]>>) {
    return (result as Extract<typeof result, { ok: false }>).value;
  }
});
