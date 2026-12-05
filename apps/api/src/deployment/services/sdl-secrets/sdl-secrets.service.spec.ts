import type { SDLInput } from "@akashnetwork/chain-sdk";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";
import createError from "http-errors";

import type { CreateLogger } from "@src/core/providers/logging.provider";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import { MAX_SDL_REFERENCE_NAME_LENGTH, SdlReferenceService } from "@src/deployment/services/sdl-reference/sdl-reference.service";
import type { SdlSecrets } from "@src/deployment/services/sdl-secrets-unsealer/sdl-secrets-unsealer.service";
import type { SdlSecretsUnsealerService } from "@src/deployment/services/sdl-secrets-unsealer/sdl-secrets-unsealer.service";
import { SECRET_UNREADABLE_ERROR_CODE } from "@src/secret/config/secret-at-rest.config";
import type { SecretCipherService } from "@src/secret/services/secret-cipher/secret-cipher.service";
import { isSealedForOrganization, SdlSecretsService, STORED_SECRETS_UNAVAILABLE_ERROR_CODE, unreferencedNameError } from "./sdl-secrets.service";

import { mockConfigService } from "@test/mocks/config-service.mock";

const SEAL = "sealed.secrets.token.for.tests";
const RAW_SDL = "version: '2.0'";
const MAX_COUNT = 100;
const MAX_NAME_BYTES = MAX_SDL_REFERENCE_NAME_LENGTH;
const MAX_VALUE_BYTES = 16 * 1024;

function sdlWith(services: Record<string, string[]>): SDLInput {
  return { services: Object.fromEntries(Object.entries(services).map(([name, env]) => [name, { env }])) } as unknown as SDLInput;
}

describe(SdlSecretsService.name, () => {
  describe("receive", () => {
    it("returns the value a reference names", async () => {
      const { service } = setup({ supplied: { TOKEN: "resolved" } });

      const result = await service.receive({ sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL });

      expect(result.ok).toBe(true);
      expect(receivedOf(result)).toEqual({ TOKEN: "resolved" });
    });

    it("accepts one value several services reference", async () => {
      const { service } = setup({ supplied: { TOKEN: "shared" } });

      const result = await service.receive({
        sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"], worker: ["TOKEN=ac-secret://TOKEN"], cron: ["TOKEN=ac-secret://TOKEN"] }),
        rawSdl: RAW_SDL,
        sealedSecrets: SEAL
      });

      expect(receivedOf(result)).toEqual({ TOKEN: "shared" });
    });

    it("accepts names referenced from different services", async () => {
      const { service } = setup({ supplied: { TOKEN: "one", DATABASE_URL: "two" } });

      const result = await service.receive({
        sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"], db: ["DATABASE_URL=ac-secret://DATABASE_URL"] }),
        rawSdl: RAW_SDL,
        sealedSecrets: SEAL
      });

      expect(receivedOf(result)).toEqual({ TOKEN: "one", DATABASE_URL: "two" });
    });

    it("accepts a document whose other service references nothing", async () => {
      const { service } = setup({ supplied: { TOKEN: "resolved" } });

      const result = await service.receive({
        sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"], sidecar: ["LOG_LEVEL=debug"] }),
        rawSdl: RAW_SDL,
        sealedSecrets: SEAL
      });

      expect(receivedOf(result)).toEqual({ TOKEN: "resolved" });
    });

    it("names a reference it holds no value for", async () => {
      const { service } = setup({ supplied: { OTHER: "resolved" } });

      const result = await service.receive({
        sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN", "OTHER=ac-secret://OTHER"] }),
        rawSdl: RAW_SDL,
        sealedSecrets: SEAL
      });

      expect(result.ok).toBe(false);
      expect(errorsOf(result)[0].message).toContain('no value supplied for SDL Reference "ac-secret://TOKEN" in service "web"');
    });

    it("names a supplied value no service references", async () => {
      const { service } = setup({ supplied: { TOKEN: "resolved", TYPOED: "orphan" } });

      const result = await service.receive({ sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL });

      expect(result.ok).toBe(false);
      expect(errorsOf(result)[0].message).toBe('a value was supplied for "TYPOED" but no service\'s SDL references it');
    });

    it("reports a mistake on each side of the same request", async () => {
      const { service } = setup({ supplied: { TYPOED: "orphan" } });

      const result = await service.receive({ sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL });

      expect(errorsOf(result).map(error => error.message)).toEqual([
        'no value supplied for SDL Reference "ac-secret://TOKEN" in service "web"',
        'a value was supplied for "TYPOED" but no service\'s SDL references it'
      ]);
    });

    it("counts a name referenced by one service and missing for another as referenced", async () => {
      const { service } = setup({ supplied: { TOKEN: "resolved" } });

      const result = await service.receive({
        sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"], worker: ["LOG_LEVEL=debug"] }),
        rawSdl: RAW_SDL,
        sealedSecrets: SEAL
      });

      expect(result.ok).toBe(true);
    });

    it("carries an unreferenced name in the error params as well as its message", async () => {
      const name = `A${"b".repeat(MAX_NAME_BYTES - 1)}`;
      const { service } = setup({ supplied: { [name]: "orphan" } });

      const result = await service.receive({ sdl: sdlWith({ web: ["LOG_LEVEL=debug"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL });

      expect(errorsOf(result)[0].message).toContain(name);
      expect(errorsOf(result)[0].params).toEqual({ name });
    });

    it("says nothing about a supplied value in the mistake it reports", async () => {
      const value = faker.string.alphanumeric(32);
      const { service } = setup({ supplied: { TYPOED: value } });

      const result = await service.receive({ sdl: sdlWith({ web: ["LOG_LEVEL=debug"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL });

      expect(JSON.stringify(errorsOf(result))).not.toContain(value);
    });

    it("accepts a name spelling an Object.prototype member supplied for it", async () => {
      const { service } = setup({ supplied: JSON.parse('{"constructor":"resolved"}') as SdlSecrets });

      const result = await service.receive({ sdl: sdlWith({ web: ["C=ac-secret://constructor"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL });

      expect(result.ok).toBe(true);
    });

    it("refuses a reference whose name spells an Object.prototype member nothing was supplied for", async () => {
      const { service } = setup({ supplied: {} });

      const result = await service.receive({ sdl: sdlWith({ web: ["C=ac-secret://constructor"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL });

      expect(result.ok).toBe(false);
    });

    it("accepts a create that references nothing and supplies nothing without opening a seal", async () => {
      const { service, unsealerService } = setup();

      const result = await service.receive({ sdl: sdlWith({ web: ["LOG_LEVEL=debug"] }), rawSdl: RAW_SDL });

      expect(receivedOf(result)).toEqual({});
      expect(unsealerService.open).not.toHaveBeenCalled();
    });

    it("names every reference of a create that supplies no seal at all", async () => {
      const { service } = setup();

      const result = await service.receive({ sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"], db: ["URL=ac-secret://URL"] }), rawSdl: RAW_SDL });

      expect(errorsOf(result).map(error => error.message)).toEqual([
        'no value supplied for SDL Reference "ac-secret://TOKEN" in service "web"',
        'no value supplied for SDL Reference "ac-secret://URL" in service "db"'
      ]);
    });

    it("ignores a reference of a kind a sealed payload does not answer", async () => {
      const { service, unsealerService } = setup();

      const result = await service.receive({ sdl: sdlWith({ web: ["MODE=ac-probe://MODE"] }), rawSdl: RAW_SDL });

      expect(result.ok).toBe(true);
      expect(unsealerService.open).not.toHaveBeenCalled();
    });

    it("binds the seal to the sdl exactly as it arrived", async () => {
      const { service, unsealerService } = setup({ supplied: {} });
      const rawSdl = "version: '2.0'\nservices:\n  web:\n    image: nginx\n";

      await service.receive({ sdl: sdlWith({ web: ["LOG_LEVEL=debug"] }), rawSdl, sealedSecrets: SEAL });

      expect(unsealerService.open).toHaveBeenCalledWith({ seal: SEAL, sdl: rawSdl });
    });

    it("refuses more secrets than a deployment may carry", async () => {
      const supplied = Object.fromEntries(Array.from({ length: MAX_COUNT + 1 }, (_, index) => [`SECRET_${index}`, "value"]));
      const { service } = setup({ supplied });

      await expect(service.receive({ sdl: sdlWith({ web: ["LOG_LEVEL=debug"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL })).rejects.toMatchObject({
        status: 400,
        message: `At most ${MAX_COUNT} secrets may be supplied for one deployment`
      });
    });

    it("accepts exactly as many secrets as a deployment may carry", async () => {
      const names = Array.from({ length: MAX_COUNT }, (_, index) => `SECRET_${index}`);
      const { service } = setup({ supplied: Object.fromEntries(names.map(name => [name, "value"])) });

      const result = await service.receive({
        sdl: sdlWith({ web: names.map(name => `${name}=ac-secret://${name}`) }),
        rawSdl: RAW_SDL,
        sealedSecrets: SEAL
      });

      expect(result.ok).toBe(true);
    });

    it("refuses a value above the size a secret may be", async () => {
      const { service } = setup({ supplied: { TOKEN: "x".repeat(MAX_VALUE_BYTES + 1) } });

      await expect(service.receive({ sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL })).rejects.toMatchObject({
        status: 400,
        message: `Secret "TOKEN" exceeds the maximum value size of ${MAX_VALUE_BYTES} bytes once JSON-encoded`
      });
    });

    it("accepts a value of exactly the size a secret may be", async () => {
      const { service } = setup({ supplied: { TOKEN: "x".repeat(MAX_VALUE_BYTES) } });

      const result = await service.receive({ sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL });

      expect(result.ok).toBe(true);
    });

    it("measures a value in bytes rather than in characters", async () => {
      const { service } = setup({ supplied: { TOKEN: "🔐".repeat(MAX_VALUE_BYTES / 4 + 1) } });

      await expect(service.receive({ sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL })).rejects.toMatchObject({
        status: 400
      });
    });

    it("measures a value as the seal will carry it, so an escaped character costs what it costs", async () => {
      const quoted = '"'.repeat(MAX_VALUE_BYTES / 2);

      await expect(
        setup({ supplied: { TOKEN: quoted } }).service.receive({ sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL })
      ).resolves.toMatchObject({ ok: true });

      await expect(
        setup({ supplied: { TOKEN: `${quoted}"` } }).service.receive({
          sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }),
          rawSdl: RAW_SDL,
          sealedSecrets: SEAL
        })
      ).rejects.toMatchObject({ status: 400, message: `Secret "TOKEN" exceeds the maximum value size of ${MAX_VALUE_BYTES} bytes once JSON-encoded` });
    });

    it("refuses a supplied name longer than any sdl could reference", async () => {
      const name = "N".repeat(MAX_NAME_BYTES + 1);
      const { service } = setup({ supplied: { [name]: "value" } });

      await expect(service.receive({ sdl: sdlWith({ web: ["LOG_LEVEL=debug"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL })).rejects.toMatchObject({
        status: 400,
        message: `Secret name "${name}" exceeds the maximum of ${MAX_NAME_BYTES} bytes`
      });
    });

    it("accepts a supplied name of exactly the length an sdl could reference", async () => {
      const name = `A${"b".repeat(MAX_NAME_BYTES - 1)}`;
      const { service } = setup({ supplied: { [name]: "value" } });

      const result = await service.receive({ sdl: sdlWith({ web: [`T=ac-secret://${name}`] }), rawSdl: RAW_SDL, sealedSecrets: SEAL });

      expect(result.ok).toBe(true);
    });

    it("measures a supplied name the way the seal carries it too", async () => {
      const { service } = setup({ supplied: { ['"'.repeat(MAX_NAME_BYTES / 2 + 1)]: "value" } });

      await expect(service.receive({ sdl: sdlWith({ web: ["LOG_LEVEL=debug"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL })).rejects.toMatchObject({
        status: 400
      });
    });

    it("bounds an oversized name it echoes into the refusal", async () => {
      const { service } = setup({ supplied: { ["N".repeat(500)]: "value" } });

      await expect(service.receive({ sdl: sdlWith({ web: ["LOG_LEVEL=debug"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL })).rejects.toMatchObject({
        message: `Secret name "${"N".repeat(120)}" exceeds the maximum of ${MAX_NAME_BYTES} bytes`
      });
    });

    it("refuses on the name before measuring the value", async () => {
      const name = "N".repeat(MAX_NAME_BYTES + 1);
      const { service } = setup({ supplied: { [name]: "d".repeat(MAX_VALUE_BYTES + 1) } });

      await expect(service.receive({ sdl: sdlWith({ web: ["LOG_LEVEL=debug"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL })).rejects.toMatchObject({
        message: `Secret name "${name}" exceeds the maximum of ${MAX_NAME_BYTES} bytes`
      });
    });

    it("says nothing about an oversized value in the refusal it returns", async () => {
      const value = `${faker.string.alphanumeric(32)}${"x".repeat(MAX_VALUE_BYTES)}`;
      const { service } = setup({ supplied: { TOKEN: value } });

      await expect(service.receive({ sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL })).rejects.toSatisfy(
        (error: Error) => !error.message.includes(value.slice(0, 32))
      );
    });

    it("refuses on count before measuring any value", async () => {
      const supplied = Object.fromEntries(Array.from({ length: MAX_COUNT + 1 }, (_, index) => [`SECRET_${index}`, "x".repeat(MAX_VALUE_BYTES + 1)]));
      const { service } = setup({ supplied });

      await expect(service.receive({ sdl: sdlWith({ web: ["LOG_LEVEL=debug"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL })).rejects.toMatchObject({
        message: `At most ${MAX_COUNT} secrets may be supplied for one deployment`
      });
    });

    it("logs a name once however many services and entries reference it", async () => {
      const { service, logger } = setup({ supplied: { TOKEN: "shared" } });

      await service.receive({
        sdl: sdlWith({ web: ["A=ac-secret://TOKEN", "B=ac-secret://TOKEN"], worker: ["C=ac-secret://TOKEN"] }),
        rawSdl: RAW_SDL,
        sealedSecrets: SEAL
      });

      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ referencedNames: ["TOKEN"], serviceCount: 2 }));
    });

    it("logs the names an sdl references and only the count of what was supplied", async () => {
      const value = faker.string.alphanumeric(32);
      const { service, logger } = setup({ supplied: { TOKEN: value } });

      await service.receive({ sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL });

      expect(logger.info).toHaveBeenCalledWith({
        event: "SDL_SECRETS_RECEIVED",
        suppliedCount: 1,
        inheritedCount: 0,
        referencedNames: ["TOKEN"],
        serviceCount: 1
      });
    });

    describe("values inherited from another deployment", () => {
      it("accepts a reference answered by the inherited set alone, without opening a seal", async () => {
        const { service, unsealerService } = setup();

        const result = await service.receive({
          sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN", "DATABASE_URL=ac-secret://DATABASE_URL"] }),
          rawSdl: RAW_SDL,
          inherited: { TOKEN: "carried", DATABASE_URL: "carried-too" }
        });

        expect(result.ok).toBe(true);
        expect(receivedOf(result)).toEqual({});
        expect(unsealerService.open).not.toHaveBeenCalled();
      });

      it("names only the references neither set answers", async () => {
        const { service } = setup({ supplied: { TOKEN: "supplied" } });

        const result = await service.receive({
          sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN", "DATABASE_URL=ac-secret://DATABASE_URL", "API_KEY=ac-secret://API_KEY"] }),
          rawSdl: RAW_SDL,
          sealedSecrets: SEAL,
          inherited: { DATABASE_URL: "carried" }
        });

        expect(errorsOf(result)).toEqual([expect.objectContaining({ params: expect.objectContaining({ name: "API_KEY" }) })]);
      });

      it("keeps naming an unanswered reference when nothing was supplied and nothing inherited covers it", async () => {
        const { service } = setup();

        const result = await service.receive({
          sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }),
          rawSdl: RAW_SDL,
          inherited: { UNRELATED: "carried" }
        });

        expect(errorsOf(result)).toEqual([expect.objectContaining({ params: expect.objectContaining({ name: "TOKEN" }) })]);
      });

      it("says nothing about an inherited name no service references, because a source carries more than one deployment needs", async () => {
        const { service } = setup();

        const result = await service.receive({
          sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }),
          rawSdl: RAW_SDL,
          inherited: { TOKEN: "carried", SPARE: "carried-too" }
        });

        expect(result.ok).toBe(true);
      });

      it("still refuses a supplied name no service references, which the caller did choose for this request", async () => {
        const { service } = setup({ supplied: { SPARE: "supplied" } });

        const result = await service.receive({
          sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }),
          rawSdl: RAW_SDL,
          sealedSecrets: SEAL,
          inherited: { TOKEN: "carried" }
        });

        expect(errorsOf(result)).toEqual([expect.objectContaining({ params: { name: "SPARE" } })]);
      });

      it("says nothing at all for a create that references no secret and supplies none, the hottest write path", async () => {
        const { service, logger } = setup();

        await service.receive({ sdl: sdlWith({ web: ["LOG_LEVEL=debug"] }), rawSdl: RAW_SDL });

        expect(logger.info).not.toHaveBeenCalled();
      });

      it("prefers a usable inherited value to a supplied name holding no string", async () => {
        const { service } = setup({ supplied: { TOKEN: 0 as unknown as string } });

        const result = await service.receive({
          sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }),
          rawSdl: RAW_SDL,
          sealedSecrets: SEAL,
          inherited: { TOKEN: "carried" }
        });

        expect(result.ok).toBe(true);
      });

      it("logs how many values it inherited and none of them", async () => {
        const value = faker.string.alphanumeric(32);
        const { service, logger } = setup();

        await service.receive({ sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }), rawSdl: RAW_SDL, inherited: { TOKEN: value } });

        expect(logger.info).toHaveBeenCalledWith({
          event: "SDL_SECRETS_RECEIVED",
          suppliedCount: 0,
          inheritedCount: 1,
          referencedNames: ["TOKEN"],
          serviceCount: 1
        });
      });
    });
  });

  describe("sealForStorage", () => {
    it("seals the whole set as one token bound to its owner and its deployment", async () => {
      const { service, secretCipherService } = setup();
      const secrets = { TOKEN: "one", DATABASE_URL: "two" };

      await service.sealForStorage({ userId: "user-1", dseq: "1420000", secrets });

      expect(secretCipherService.encrypt).toHaveBeenCalledWith({ userId: "user-1" }, JSON.stringify(secrets), { sub: "user-1", dseq: "1420000" });
    });

    it("returns the token the cipher produced", async () => {
      const { service } = setup();

      await expect(service.sealForStorage({ userId: "user-1", dseq: "1420000", secrets: { TOKEN: "one" } })).resolves.toBe("encrypted");
    });

    it("spends one encryption however many secrets the deployment has", async () => {
      const { service, secretCipherService } = setup();
      const secrets = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`SECRET_${index}`, "value"]));

      await service.sealForStorage({ userId: "user-1", dseq: "1420000", secrets });

      expect(secretCipherService.encrypt).toHaveBeenCalledOnce();
    });

    it("writes no token for a deployment that supplied nothing", async () => {
      const { service, secretCipherService } = setup();

      await expect(service.sealForStorage({ userId: "user-1", dseq: "1420000", secrets: {} })).resolves.toBeNull();
      expect(secretCipherService.encrypt).not.toHaveBeenCalled();
    });

    it("says nothing about a value in what it logs", async () => {
      const value = faker.string.alphanumeric(32);
      const { service, logger } = setup();

      await service.sealForStorage({ userId: "user-1", dseq: "1420000", secrets: { TOKEN: value } });

      expect(logger.info).toHaveBeenCalledWith({ event: "SDL_SECRETS_SEALED", userId: "user-1", dseq: "1420000", secretCount: 1 });
    });

    describe("a deployment on a team's wallet", () => {
      it("seals under the team's key, bound to the team and the deployment, once team data keys are on", async () => {
        const { service, secretCipherService } = setup({ teamDataKeys: true });
        const secrets = { TOKEN: "one" };

        await service.sealForStorage({ userId: "user-1", teamId: "team-1", dseq: "1420000", secrets });

        expect(secretCipherService.encrypt).toHaveBeenCalledWith({ organizationId: "team-1" }, JSON.stringify(secrets), { org: "team-1", dseq: "1420000" });
      });

      it("keeps sealing under the filer's key while team data keys are off", async () => {
        const { service, secretCipherService } = setup({ teamDataKeys: false });

        await service.sealForStorage({ userId: "user-1", teamId: "team-1", dseq: "1420000", secrets: { TOKEN: "one" } });

        expect(secretCipherService.encrypt).toHaveBeenCalledWith({ userId: "user-1" }, expect.any(String), { sub: "user-1", dseq: "1420000" });
      });

      it("opens what it sealed for the team from the team's row", async () => {
        const { service, secretCipherService } = setup({ teamDataKeys: true, stored: { TOKEN: "one" } });
        secretCipherService.encrypt.mockImplementation(async (_owner, _value, binding) => tokenWithHeader(binding));
        const sealedSecrets = (await service.sealForStorage({ userId: "user-1", teamId: "team-1", dseq: "1420000", secrets: { TOKEN: "one" } }))!;

        await expect(service.openStored({ userId: null, organizationId: "team-1", dseq: "1420000", sealedSecrets })).resolves.toEqual({ TOKEN: "one" });
        expect(secretCipherService.decrypt).toHaveBeenCalledWith({ organizationId: "team-1" }, sealedSecrets, { org: "team-1", dseq: "1420000" });
      });
    });

    describe("sealForTeam", () => {
      it("seals under the team's key even while team data keys are off", async () => {
        const { service, secretCipherService } = setup({ teamDataKeys: false });
        const secrets = { TOKEN: "one" };

        await expect(service.sealForTeam({ teamId: "team-1", dseq: "1420000", secrets })).resolves.toBe("encrypted");
        expect(secretCipherService.encrypt).toHaveBeenCalledWith({ organizationId: "team-1" }, JSON.stringify(secrets), { org: "team-1", dseq: "1420000" });
      });

      it("writes no token for a deployment that holds nothing", async () => {
        const { service, secretCipherService } = setup();

        await expect(service.sealForTeam({ teamId: "team-1", dseq: "1420000", secrets: {} })).resolves.toBeNull();
        expect(secretCipherService.encrypt).not.toHaveBeenCalled();
      });
    });

    it("never seals a personal deployment for a team", async () => {
      const { service, secretCipherService } = setup({ teamDataKeys: true });

      await service.sealForStorage({ userId: "user-1", teamId: null, dseq: "1420000", secrets: { TOKEN: "one" } });

      expect(secretCipherService.encrypt).toHaveBeenCalledWith({ userId: "user-1" }, expect.any(String), { sub: "user-1", dseq: "1420000" });
    });
  });

  describe("openStored", () => {
    it("opens the token under the binding the seal was written with", async () => {
      const { service, secretCipherService } = setup({ stored: { TOKEN: "one" } });

      await service.openStored({ userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets: SEAL });

      expect(secretCipherService.decrypt).toHaveBeenCalledWith({ userId: "user-1" }, SEAL, { sub: "user-1", dseq: "1420000" });
    });

    it("returns every value the token carries", async () => {
      const secrets = { TOKEN: faker.string.alphanumeric(32), DATABASE_URL: `postgres://app:${faker.string.alphanumeric(16)}@db/app` };
      const { service } = setup({ stored: secrets });

      await expect(service.openStored({ userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets: SEAL })).resolves.toEqual(secrets);
    });

    it("says nothing about a value in what it logs", async () => {
      const value = faker.string.alphanumeric(32);
      const { service, logger } = setup({ stored: { TOKEN: value } });

      await service.openStored({ userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets: SEAL });

      expect(logger.info).toHaveBeenCalledWith({ event: "SDL_SECRETS_STORED_OPENED", userId: "user-1", dseq: "1420000", secretCount: 1 });
    });

    it("refuses a payload that is not a flat set of string values", async () => {
      const { service, secretCipherService } = setup();
      secretCipherService.decrypt.mockResolvedValue(JSON.stringify({ TOKEN: { nested: "one" } }));

      await expect(service.openStored({ userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets: SEAL })).rejects.toMatchObject({ status: 500 });
    });

    it("refuses a payload that is not json at all", async () => {
      const { service, secretCipherService } = setup();
      secretCipherService.decrypt.mockResolvedValue("not-json");

      await expect(service.openStored({ userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets: SEAL })).rejects.toMatchObject({ status: 500 });
    });

    it("logs a payload it cannot read as the fault of the console that wrote it", async () => {
      const { service, secretCipherService, logger } = setup();
      secretCipherService.decrypt.mockResolvedValue("[]");

      await expect(service.openStored({ userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets: SEAL })).rejects.toThrow();
      expect(logger.error).toHaveBeenCalledWith({ event: "SDL_SECRETS_STORED_PAYLOAD_INVALID", userId: "user-1", dseq: "1420000" });
    });

    it("lets a token the cipher refuses fail untouched", async () => {
      const refusal = Object.assign(new Error("Unable to read the stored value"), { status: 500 });
      const { service, secretCipherService } = setup();
      secretCipherService.decrypt.mockRejectedValue(refusal);

      await expect(service.openStored({ userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets: SEAL })).rejects.toBe(refusal);
    });

    describe("a token sealed for another member than the one the row is filed under", () => {
      it("answers that the stored secrets can no longer be opened and that a full replacement stores them again", async () => {
        const { service } = setup();

        await expect(service.openStored({ userId: "user-2", organizationId: null, dseq: "1420000", sealedSecrets: tokenWithHeader() })).rejects.toMatchObject({
          status: 409,
          errorCode: STORED_SECRETS_UNAVAILABLE_ERROR_CODE,
          message: expect.stringContaining("Replace its definition through PUT /v1/deployments/{dseq}/definition, supplying every secret value")
        });
      });

      it("spends no key-service call on it and logs who it was opened for", async () => {
        const { service, secretCipherService, logger } = setup();

        await expect(service.openStored({ userId: "user-2", organizationId: null, dseq: "1420000", sealedSecrets: tokenWithHeader() })).rejects.toThrow();

        expect(secretCipherService.decrypt).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith({ event: "SDL_SECRETS_SEALED_FOR_ANOTHER_USER", userId: "user-2", dseq: "1420000" });
      });

      it("opens a token sealed for the member the row is filed under", async () => {
        const { service, secretCipherService } = setup({ stored: { TOKEN: "one" } });

        await expect(service.openStored({ userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets: tokenWithHeader() })).resolves.toEqual({
          TOKEN: "one"
        });
        expect(secretCipherService.decrypt).toHaveBeenCalled();
      });

      it("answers the same for a row whose member has deleted their account, spending no key-service call", async () => {
        const { service, secretCipherService } = setup();

        await expect(service.openStored({ userId: null, organizationId: "team-1", dseq: "1420000", sealedSecrets: tokenWithHeader() })).rejects.toMatchObject({
          status: 409,
          errorCode: STORED_SECRETS_UNAVAILABLE_ERROR_CODE
        });
        expect(secretCipherService.decrypt).not.toHaveBeenCalled();
      });
    });

    describe("a token sealed under a team's key", () => {
      it("opens it under the key of the team the row is filed in, bound to that team and the deployment", async () => {
        const { service, secretCipherService } = setup({ stored: { TOKEN: "one" } });
        const sealedSecrets = tokenWithHeader({ org: "team-1", dseq: "1420000" });

        await expect(service.openStored({ userId: "user-2", organizationId: "team-1", dseq: "1420000", sealedSecrets })).resolves.toEqual({ TOKEN: "one" });
        expect(secretCipherService.decrypt).toHaveBeenCalledExactlyOnceWith({ organizationId: "team-1" }, sealedSecrets, { org: "team-1", dseq: "1420000" });
      });

      it("opens it for a row whose member has deleted their account", async () => {
        const { service } = setup({ stored: { TOKEN: "one" } });
        const sealedSecrets = tokenWithHeader({ org: "team-1", dseq: "1420000" });

        await expect(service.openStored({ userId: null, organizationId: "team-1", dseq: "1420000", sealedSecrets })).resolves.toEqual({ TOKEN: "one" });
      });

      it("binds it to the row's team rather than to the one its header names", async () => {
        const { service, secretCipherService } = setup({ stored: { TOKEN: "one" } });
        const sealedSecrets = tokenWithHeader({ org: "team-2", dseq: "1420000" });

        await service.openStored({ userId: "user-1", organizationId: "team-1", dseq: "1420000", sealedSecrets });

        expect(secretCipherService.decrypt).toHaveBeenCalledExactlyOnceWith({ organizationId: "team-1" }, sealedSecrets, { org: "team-1", dseq: "1420000" });
      });

      it("refuses it on a row filed in no organization, as a token beyond any key, without a key-service call", async () => {
        const { service, secretCipherService, logger } = setup();
        const sealedSecrets = tokenWithHeader({ org: "team-1", dseq: "1420000" });

        await expect(service.openStored({ userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets })).rejects.toMatchObject({
          status: 500,
          errorCode: SECRET_UNREADABLE_ERROR_CODE
        });
        expect(secretCipherService.decrypt).not.toHaveBeenCalled();
        expect(logger.error).toHaveBeenCalledWith({ event: "SDL_SECRETS_SEALED_FOR_ORGANIZATION_OUTSIDE_ONE", userId: "user-1", dseq: "1420000" });
      });
    });

    describe("a token that will not decrypt", () => {
      it("records the failure against the deployment, with the claims its header carries", async () => {
        const { service, secretCipherService, logger } = setup();
        secretCipherService.decrypt.mockRejectedValue(createError(500, "Unable to read stored secrets"));

        await expect(service.openStored({ userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets: tokenWithHeader() })).rejects.toThrow();

        expect(logger.error).toHaveBeenCalledWith({
          event: "SECRET_DECRYPT_FAILED",
          userId: "user-1",
          dseq: "1420000",
          claims: { alg: "dir", enc: "A256GCM", kid: "data-key-1", sub: "user-1", dseq: "1420000" }
        });
      });

      it("records none of the token's own bytes", async () => {
        const { service, secretCipherService, logger } = setup();
        const sealedSecrets = tokenWithHeader();
        secretCipherService.decrypt.mockRejectedValue(createError(500, "Unable to read stored secrets"));

        await expect(service.openStored({ userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets })).rejects.toThrow();

        const [[recorded]] = vi.mocked(logger.error).mock.calls;
        expect(JSON.stringify(recorded)).not.toContain(sealedSecrets.split(".")[3]);
      });

      it("says so even when the header itself cannot be read", async () => {
        const { service, secretCipherService, logger } = setup();
        secretCipherService.decrypt.mockRejectedValue(createError(500, "Unable to read stored secrets"));

        await expect(service.openStored({ userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets: SEAL })).rejects.toThrow();

        expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "SECRET_DECRYPT_FAILED", claims: undefined }));
      });

      it("keeps the retryable status of a key service that is merely unreachable", async () => {
        const { service, secretCipherService } = setup();
        secretCipherService.decrypt.mockRejectedValue(createError(503, "Service temporarily unavailable"));

        await expect(service.openStored({ userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets: tokenWithHeader() })).rejects.toMatchObject({
          status: 503
        });
      });

      it("records nothing for a key service that is merely unreachable, which is no evidence of tampering", async () => {
        const { service, secretCipherService, logger } = setup();
        secretCipherService.decrypt.mockRejectedValue(createError(503, "Service temporarily unavailable"));

        await expect(service.openStored({ userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets: tokenWithHeader() })).rejects.toThrow();

        expect(logger.error).not.toHaveBeenCalledWith(expect.objectContaining({ event: "SECRET_DECRYPT_FAILED" }));
      });

      it("still records a permanent failure that carries no status at all", async () => {
        const { service, secretCipherService, logger } = setup();
        secretCipherService.decrypt.mockRejectedValue(new Error("boom"));

        await expect(service.openStored({ userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets: tokenWithHeader() })).rejects.toThrow();

        expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "SECRET_DECRYPT_FAILED" }));
      });
    });
  });

  describe("receiveReplacement", () => {
    const DEPARTED_MEMBERS_ROW = { userId: null, organizationId: "team-1", dseq: "1420000" };

    it("receives a replacement over a readable token, inheriting what it holds", async () => {
      const { service, unsealerService } = setup({ stored: { TOKEN: "held" }, supplied: { OTHER: "fresh" } });

      await expect(
        service.receiveReplacement(
          { userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets: tokenWithHeader() },
          { sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN", "OTHER=ac-secret://OTHER"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL }
        )
      ).resolves.toEqual({ held: { TOKEN: "held" }, received: { ok: true, value: { OTHER: "fresh" } } });
      expect(unsealerService.open).toHaveBeenCalledTimes(1);
    });

    describe("a token sealed for a member who deleted their account", () => {
      it("sets it aside for a replacement that supplies every value it references, opening the client's seal once", async () => {
        const { service, unsealerService, logger } = setup({ supplied: { TOKEN: "fresh" } });

        await expect(
          service.receiveReplacement(
            { ...DEPARTED_MEMBERS_ROW, sealedSecrets: tokenWithHeader() },
            { sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL }
          )
        ).resolves.toEqual({ held: {}, received: { ok: true, value: { TOKEN: "fresh" } } });
        expect(unsealerService.open).toHaveBeenCalledTimes(1);
        expect(logger.info).toHaveBeenCalledWith({ event: "SDL_SECRETS_UNAVAILABLE_TOKEN_SET_ASIDE", userId: null, dseq: "1420000" });
      });

      it("sets it aside for a replacement that references no secret at all", async () => {
        const { service } = setup();

        await expect(
          service.receiveReplacement(
            { ...DEPARTED_MEMBERS_ROW, sealedSecrets: tokenWithHeader() },
            { sdl: sdlWith({ web: ["MODE=production"] }), rawSdl: RAW_SDL }
          )
        ).resolves.toEqual({ held: {}, received: { ok: true, value: {} } });
      });

      it("sets it aside and reports a supplied name the replacement no longer references, as it would over a readable token", async () => {
        const { service } = setup({ supplied: { TOKEN: "fresh", RETIRED: "fresh" } });

        await expect(
          service.receiveReplacement(
            { ...DEPARTED_MEMBERS_ROW, sealedSecrets: tokenWithHeader() },
            { sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL }
          )
        ).resolves.toEqual({ held: {}, received: { ok: false, value: [unreferencedNameError("RETIRED")] } });
      });

      it("still refuses a replacement that leaves a reference to the stored value", async () => {
        const { service } = setup({ supplied: { OTHER: "fresh" } });

        await expect(
          service.receiveReplacement(
            { ...DEPARTED_MEMBERS_ROW, sealedSecrets: tokenWithHeader() },
            { sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN", "OTHER=ac-secret://OTHER"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL }
          )
        ).rejects.toMatchObject({ status: 409, errorCode: STORED_SECRETS_UNAVAILABLE_ERROR_CODE });
      });
    });

    it("refuses a token that failed to decrypt even when every value is supplied", async () => {
      const refusal = createError(500, "Unable to read stored secrets", { errorCode: SECRET_UNREADABLE_ERROR_CODE });
      const { service, secretCipherService, unsealerService } = setup({ supplied: { TOKEN: "fresh" } });
      secretCipherService.decrypt.mockRejectedValue(refusal);

      await expect(
        service.receiveReplacement(
          { userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets: tokenWithHeader() },
          { sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL }
        )
      ).rejects.toBe(refusal);
      expect(unsealerService.open).not.toHaveBeenCalled();
    });

    it("lets an unreachable key service fail as the retryable error it is", async () => {
      const outage = createError(503, "Service temporarily unavailable");
      const { service, secretCipherService } = setup({ supplied: { TOKEN: "fresh" } });
      secretCipherService.decrypt.mockRejectedValue(outage);

      await expect(
        service.receiveReplacement(
          { userId: "user-1", organizationId: null, dseq: "1420000", sealedSecrets: tokenWithHeader() },
          { sdl: sdlWith({ web: ["TOKEN=ac-secret://TOKEN"] }), rawSdl: RAW_SDL, sealedSecrets: SEAL }
        )
      ).rejects.toBe(outage);
    });
  });

  describe("receiveForMerge", () => {
    it("opens a seal without holding it to what the sdl declares", async () => {
      const supplied = { s0_e0: "rotated" };
      const { service } = setup({ supplied });

      await expect(service.receiveForMerge({ rawSdl: "version: '2.0'", sealedSecrets: SEAL })).resolves.toEqual(supplied);
    });

    it("binds the seal to the sdl it was given", async () => {
      const { service, unsealerService } = setup({ supplied: {} });

      await service.receiveForMerge({ rawSdl: "version: '2.0'", sealedSecrets: SEAL });

      expect(unsealerService.open).toHaveBeenCalledWith({ seal: SEAL, sdl: "version: '2.0'" });
    });

    it("holds what one request supplies to the count a deployment may carry", async () => {
      const supplied = Object.fromEntries(Array.from({ length: 3 }, (_, index) => [`s0_e${index}`, "value"]));
      const { service } = setup({ supplied, maxCount: 2 });

      await expect(service.receiveForMerge({ rawSdl: "version: '2.0'", sealedSecrets: SEAL })).rejects.toMatchObject({ status: 400 });
    });

    it("holds what one request supplies to the size a secret may be", async () => {
      const { service } = setup({ supplied: { s0_e0: "x".repeat(50) }, maxValueBytes: 10 });

      await expect(service.receiveForMerge({ rawSdl: "version: '2.0'", sealedSecrets: SEAL })).rejects.toMatchObject({ status: 400 });
    });

    it("bounds only the request, leaving the merged set to be measured by its own caller", async () => {
      const supplied = Object.fromEntries(Array.from({ length: 2 }, (_, index) => [`s0_e${index}`, "value"]));
      const { service } = setup({ supplied, maxCount: 2 });

      await expect(service.receiveForMerge({ rawSdl: "version: '2.0'", sealedSecrets: SEAL })).resolves.toEqual(supplied);
    });
  });

  describe("assertStorable", () => {
    it("refuses a set larger than the count a deployment may carry, however it was assembled", () => {
      const { service } = setup({ maxCount: 2 });
      const merged = Object.fromEntries(Array.from({ length: 3 }, (_, index) => [`s0_e${index}`, "value"]));

      expect(() => service.assertStorable(merged, "carried")).toThrow(expect.objectContaining({ status: 400 }));
    });

    it("refuses a value larger than a secret may be", () => {
      const { service } = setup({ maxValueBytes: 10 });

      expect(() => service.assertStorable({ s0_e0: "x".repeat(50) }, "carried")).toThrow(expect.objectContaining({ status: 400 }));
    });

    it("accepts a set exactly at the count a deployment may carry", () => {
      const { service } = setup({ maxCount: 2 });

      expect(() => service.assertStorable({ s0_e0: "a", s0_e1: "b" }, "carried")).not.toThrow();
    });

    it("names the count it enforces rather than the request that reached it", () => {
      const { service } = setup({ maxCount: 2 });
      const merged = Object.fromEntries(Array.from({ length: 3 }, (_, index) => [`s0_e${index}`, "value"]));

      expect(() => service.assertStorable(merged, "carried")).toThrow(/At most 2 secrets/);
    });

    it("blames inheritance only for a carried set", () => {
      const { service } = setup({ maxCount: 2 });
      const merged = Object.fromEntries(Array.from({ length: 3 }, (_, index) => [`s0_e${index}`, "value"]));

      expect(() => service.assertStorable(merged, "carried")).toThrow(/carried by one deployment, counting those inherited from another/);
    });

    it("says nothing of inheritance for a merged stored set", () => {
      const { service } = setup({ maxCount: 2 });
      const merged = Object.fromEntries(Array.from({ length: 3 }, (_, index) => [`s0_e${index}`, "value"]));

      expect(() => service.assertStorable(merged, "stored")).toThrow(/stored for one deployment/);
    });
  });

  function tokenWithHeader(claims: Record<string, string> = { sub: "user-1", dseq: "1420000" }) {
    const header = Buffer.from(JSON.stringify({ alg: "dir", enc: "A256GCM", kid: "data-key-1", ...claims })).toString("base64url");

    return [header, "", "aXY", "Y2lwaGVydGV4dA", "dGFn"].join(".");
  }

  function receivedOf(result: Awaited<ReturnType<SdlSecretsService["receive"]>>) {
    return (result as Extract<typeof result, { ok: true }>).value;
  }

  function errorsOf(result: Awaited<ReturnType<SdlSecretsService["receive"]>>) {
    return (result as Extract<typeof result, { ok: false }>).value;
  }

  function setup(input?: { supplied?: SdlSecrets; stored?: SdlSecrets; maxCount?: number; maxValueBytes?: number; teamDataKeys?: boolean }) {
    const unsealerService = mock<SdlSecretsUnsealerService>({ open: vi.fn().mockResolvedValue(input?.supplied ?? {}) });
    const secretCipherService = mock<SecretCipherService>({
      encrypt: vi.fn().mockResolvedValue("encrypted"),
      decrypt: vi.fn().mockResolvedValue(JSON.stringify(input?.stored ?? {}))
    });
    const config = mockConfigService<DeploymentConfigService>({
      SDL_SECRETS_MAX_COUNT: input?.maxCount ?? MAX_COUNT,
      SDL_SECRETS_MAX_VALUE_BYTES: input?.maxValueBytes ?? MAX_VALUE_BYTES
    });
    const logger = mock<ReturnType<CreateLogger>>();
    const sdlReferenceService = new SdlReferenceService();
    const featureFlagsService = mock<FeatureFlagsService>({
      isEnabled: vi.fn(flag => flag === FeatureFlags.TEAM_DATA_KEYS && !!input?.teamDataKeys)
    });
    const service = new SdlSecretsService(unsealerService, sdlReferenceService, secretCipherService, config, featureFlagsService, () => logger);

    return { service, unsealerService, secretCipherService, logger, config };
  }
});

describe(isSealedForOrganization.name, () => {
  it("recognizes a token naming a team", () => {
    expect(isSealedForOrganization(sealedWith({ org: "team-1", dseq: "1420000" }))).toBe(true);
  });

  it("recognizes a token naming a member as not sealed for a team", () => {
    expect(isSealedForOrganization(sealedWith({ sub: "user-1", dseq: "1420000" }))).toBe(false);
  });

  it("treats a token whose header cannot be read as not sealed for a team", () => {
    expect(isSealedForOrganization("not-a-token")).toBe(false);
  });

  function sealedWith(claims: Record<string, string>) {
    return [Buffer.from(JSON.stringify({ alg: "dir", enc: "A256GCM", kid: "data-key-1", ...claims })).toString("base64url"), "", "aXY", "Y3Q", "dGFn"].join(
      "."
    );
  }
});
