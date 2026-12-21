import { mock } from "@akashnetwork/dev-config/test/mock";
import type { Ability } from "@casl/ability";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";
import createError from "http-errors";

import type { AuthService } from "@src/auth/services/auth.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { DeploymentSettingsOutput } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import type { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import { type SdlSecretsService, STORED_SECRETS_UNAVAILABLE_ERROR_CODE } from "@src/deployment/services/sdl-secrets/sdl-secrets.service";
import type { SdlSecrets } from "@src/deployment/services/sdl-secrets-unsealer/sdl-secrets-unsealer.service";
import { SECRET_UNREADABLE_ERROR_CODE, SECRET_UNREADABLE_ERROR_MESSAGE } from "@src/secret/config/secret-at-rest.config";
import { SdlSecretsInheritanceService } from "./sdl-secrets-inheritance.service";

const SOURCE = { userId: "user-1", dseq: "1420000000001" };
const REQUEST = { wallet: { userId: SOURCE.userId, organizationId: null }, dseq: SOURCE.dseq };
const TOKEN = "stored.token.aaa.bbb.ccc";
const SOURCE_ORGANIZATION_ID = "organization-1";

describe(SdlSecretsInheritanceService.name, () => {
  it("returns the values the source deployment's token opens to", async () => {
    const carried = { TOKEN: faker.string.alphanumeric(32) };
    const { service } = setup({ opened: carried });

    await expect(service.open(REQUEST)).resolves.toEqual(carried);
  });

  it("opens the token the source row holds, under the source's own key", async () => {
    const { service, sdlSecretsService } = setup();

    await service.open(REQUEST);

    expect(sdlSecretsService.openStored).toHaveBeenCalledWith({ ...SOURCE, organizationId: SOURCE_ORGANIZATION_ID, sealedSecrets: TOKEN });
  });

  it("finds the source through the wallet that owns it, only where the caller may change it", async () => {
    const { service, deploymentSettingRepository, scoped, ability } = setup();

    await service.open(REQUEST);

    expect(deploymentSettingRepository.accessibleBy).toHaveBeenCalledWith(ability, "update");
    expect(scoped.findOneOfWallet).toHaveBeenCalledWith(REQUEST.wallet, SOURCE.dseq);
  });

  it("opens an organization's source under the member it was filed by", async () => {
    const { service, sdlSecretsService } = setup({
      setting: mock<DeploymentSettingsOutput>({ sealedSecrets: TOKEN, userId: "filer-1", organizationId: "organization-1" })
    });

    await service.open({ wallet: { userId: null, organizationId: "organization-1" }, dseq: SOURCE.dseq });

    expect(sdlSecretsService.openStored).toHaveBeenCalledWith({ userId: "filer-1", organizationId: "organization-1", dseq: SOURCE.dseq, sealedSecrets: TOKEN });
  });

  it("inherits from a closed deployment, because closing a deployment keeps its secrets", async () => {
    const carried = { TOKEN: faker.string.alphanumeric(32) };
    const { service } = setup({ setting: mock<DeploymentSettingsOutput>({ sealedSecrets: TOKEN, closed: true }), opened: carried });

    await expect(service.open(REQUEST)).resolves.toEqual(carried);
  });

  it("inherits from a deployment the console recorded no sdl for, needing only its token", async () => {
    const carried = { TOKEN: faker.string.alphanumeric(32) };
    const { service } = setup({ setting: mock<DeploymentSettingsOutput>({ sealedSecrets: TOKEN, sdl: null }), opened: carried });

    await expect(service.open(REQUEST)).resolves.toEqual(carried);
  });

  describe("a source the caller cannot reach", () => {
    it("answers not found", async () => {
      const { service } = setup({ setting: undefined });

      await expect(service.open(REQUEST)).rejects.toMatchObject({ status: 404 });
    });

    it("records which owner the source was looked up under", async () => {
      const { service, logger } = setup({ setting: undefined });

      await expect(service.open({ wallet: { userId: null, organizationId: "organization-1" }, dseq: SOURCE.dseq })).rejects.toMatchObject({ status: 404 });

      expect(logger.warn).toHaveBeenCalledWith({
        event: "SDL_SECRETS_INHERIT_SOURCE_NOT_FOUND",
        userId: null,
        organizationId: "organization-1",
        dseq: SOURCE.dseq
      });
    });

    it("answers not found for a team's source whose filer has deleted their account, without opening it", async () => {
      const { service, sdlSecretsService } = setup({ setting: mock<DeploymentSettingsOutput>({ sealedSecrets: TOKEN, userId: null }) });

      await expect(service.open({ wallet: { userId: null, organizationId: "organization-1" }, dseq: SOURCE.dseq })).rejects.toMatchObject({ status: 404 });

      expect(sdlSecretsService.openStored).not.toHaveBeenCalled();
    });

    it("answers not found for a team's source whose filer has deleted their account and that holds no token", async () => {
      const { service } = setup({ setting: mock<DeploymentSettingsOutput>({ sealedSecrets: null, userId: null }) });

      await expect(service.open({ wallet: { userId: null, organizationId: "organization-1" }, dseq: SOURCE.dseq })).rejects.toMatchObject({ status: 404 });
    });
  });

  describe("a team's source whose token is sealed under the team's key", () => {
    it("opens it after its filer has deleted their account, since the team's key outlives them", async () => {
      const carried = { TOKEN: faker.string.alphanumeric(32) };
      const sealedSecrets = tokenSealedForTeam("organization-1");
      const { service, sdlSecretsService } = setup({
        setting: mock<DeploymentSettingsOutput>({ sealedSecrets, userId: null, organizationId: "organization-1" }),
        opened: carried
      });

      await expect(service.open({ wallet: { userId: null, organizationId: "organization-1" }, dseq: SOURCE.dseq })).resolves.toEqual(carried);
      expect(sdlSecretsService.openStored).toHaveBeenCalledWith({ userId: null, organizationId: "organization-1", dseq: SOURCE.dseq, sealedSecrets });
    });

    it("says nothing about whether the deployment exists", async () => {
      const { service } = setup({ setting: undefined });

      await expect(service.open(REQUEST)).rejects.toMatchObject({ message: "No deployment was found to inherit secrets from" });
    });

    it("spends no key-service call on it", async () => {
      const { service, sdlSecretsService } = setup({ setting: undefined });

      await expect(service.open(REQUEST)).rejects.toThrow();
      expect(sdlSecretsService.openStored).not.toHaveBeenCalled();
    });
  });

  describe("a source holding no token", () => {
    it("inherits nothing rather than refusing, so an unanswered reference is reported by name instead", async () => {
      const { service } = setup({ setting: mock<DeploymentSettingsOutput>({ sealedSecrets: null }) });

      await expect(service.open(REQUEST)).resolves.toEqual({});
    });

    it("does not reach the key service", async () => {
      const { service, sdlSecretsService } = setup({ setting: mock<DeploymentSettingsOutput>({ sealedSecrets: null }) });

      await service.open(REQUEST);

      expect(sdlSecretsService.openStored).not.toHaveBeenCalled();
    });

    it("records that it found nothing, so a silent no-op is distinguishable from a working inherit", async () => {
      const { service, logger } = setup({ setting: mock<DeploymentSettingsOutput>({ sealedSecrets: null, userId: SOURCE.userId }) });

      await service.open(REQUEST);

      expect(logger.info).toHaveBeenCalledWith({ event: "SDL_SECRETS_INHERIT_SOURCE_HAS_NO_SECRETS", ...SOURCE });
    });
  });

  describe("a token sealed for a member who no longer files the source", () => {
    it("answers that the inherited secrets can no longer be decrypted", async () => {
      const { service, logger } = setup({
        openStoredError: createError(409, "sealed for another member", { errorCode: STORED_SECRETS_UNAVAILABLE_ERROR_CODE })
      });

      await expect(service.open(REQUEST)).rejects.toMatchObject({ status: 409, errorCode: "inherited_secrets_unreadable" });
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "SDL_SECRETS_INHERIT_TOKEN_UNREADABLE" }));
    });
  });

  describe("a token this data key can no longer open", () => {
    it("answers conflict rather than the server error the cipher raised", async () => {
      const { service } = setup({ openStoredError: unreadableTokenError() });

      await expect(service.open(REQUEST)).rejects.toMatchObject({ status: 409 });
    });

    it("carries a code that tells the failure apart from stored state of the deployment being created", async () => {
      const { service } = setup({ openStoredError: unreadableTokenError() });

      await expect(service.open(REQUEST)).rejects.toMatchObject({ errorCode: "inherited_secrets_unreadable" });
    });

    it("explains that the secrets can no longer be decrypted", async () => {
      const { service } = setup({ openStoredError: unreadableTokenError() });

      await expect(service.open(REQUEST)).rejects.toMatchObject({
        message: "The secrets recorded for the deployment being inherited from can no longer be decrypted"
      });
    });

    it("records it as a token beyond this data key, with the cause it was given", async () => {
      const cause = unreadableTokenError();
      const { service, logger } = setup({ openStoredError: cause });

      await expect(service.open(REQUEST)).rejects.toThrow();
      expect(logger.error).toHaveBeenCalledWith({ event: "SDL_SECRETS_INHERIT_TOKEN_UNREADABLE", ...SOURCE, error: cause });
    });

    it("carries the cause on the error it raises, so a refusal can be diagnosed after the fact", async () => {
      const cause = unreadableTokenError();
      const { service } = setup({ openStoredError: cause });

      await expect(service.open(REQUEST)).rejects.toMatchObject({ cause });
    });
  });

  describe("stored state the console itself cannot read", () => {
    it("answers the same conflict, the caller's remedy being the same", async () => {
      const { service } = setup({ openStoredError: createError(500, SECRET_UNREADABLE_ERROR_MESSAGE) });

      await expect(service.open(REQUEST)).rejects.toMatchObject({ status: 409, errorCode: "inherited_secrets_unreadable" });
    });

    it("records it under its own event, so it can be told apart from a token beyond the data key", async () => {
      const cause = createError(500, SECRET_UNREADABLE_ERROR_MESSAGE);
      const { service, logger } = setup({ openStoredError: cause });

      await expect(service.open(REQUEST)).rejects.toThrow();
      expect(logger.error).toHaveBeenCalledWith({ event: "SDL_SECRETS_INHERIT_STATE_UNREADABLE", ...SOURCE, error: cause });
    });
  });

  describe("a key service that is merely unreachable", () => {
    it("keeps the transient failure rather than reporting secrets that are gone", async () => {
      const { service } = setup({ openStoredError: createError(503, "Service temporarily unavailable") });

      await expect(service.open(REQUEST)).rejects.toMatchObject({ status: 503 });
    });

    it("attaches no permanent code to it", async () => {
      const { service } = setup({ openStoredError: createError(503, "Service temporarily unavailable") });

      await expect(service.open(REQUEST)).rejects.toSatisfy((error: { errorCode?: string }) => error.errorCode === undefined);
    });
  });

  describe("a failure that never came from the cipher", () => {
    it("raises it unchanged rather than reporting secrets that are gone", async () => {
      const cause = new Error("connection terminated unexpectedly");
      const { service } = setup({ openStoredError: cause });

      await expect(service.open(REQUEST)).rejects.toBe(cause);
    });

    it("attaches no permanent code to it, so a pool blip is not read as undecryptable secrets", async () => {
      const { service } = setup({ openStoredError: new Error("connection terminated unexpectedly") });

      await expect(service.open(REQUEST)).rejects.toSatisfy((error: { errorCode?: string; status?: number }) => !error.errorCode && !error.status);
    });
  });

  it("logs how many values it inherited and none of them", async () => {
    const value = faker.string.alphanumeric(32);
    const { service, logger } = setup({ opened: { TOKEN: value } });

    await service.open(REQUEST);

    expect(logger.info).toHaveBeenCalledWith({ event: "SDL_SECRETS_INHERITED", ...SOURCE, inheritedCount: 1 });
  });

  it("never logs an inherited value", async () => {
    const value = faker.string.alphanumeric(32);
    const { service, logger } = setup({ opened: { TOKEN: value } });

    await service.open(REQUEST);

    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain(value);
  });

  function tokenSealedForTeam(organizationId: string) {
    const header = Buffer.from(JSON.stringify({ org: organizationId, dseq: SOURCE.dseq, alg: "dir", enc: "A256GCM", kid: "team-key" })).toString("base64url");

    return `${header}..iv.ciphertext.tag`;
  }

  function unreadableTokenError() {
    return createError(500, SECRET_UNREADABLE_ERROR_MESSAGE, { errorCode: SECRET_UNREADABLE_ERROR_CODE });
  }

  function setup(input?: { setting?: DeploymentSettingsOutput; opened?: SdlSecrets; openStoredError?: Error }) {
    const setting =
      "setting" in (input ?? {})
        ? input!.setting
        : mock<DeploymentSettingsOutput>({ sealedSecrets: TOKEN, userId: SOURCE.userId, organizationId: SOURCE_ORGANIZATION_ID });

    const scoped = mock<DeploymentSettingRepository>();
    scoped.findOneOfWallet.mockResolvedValue(setting);
    const deploymentSettingRepository = mock<DeploymentSettingRepository>();
    deploymentSettingRepository.accessibleBy.mockReturnValue(scoped);

    const ability = mock<Ability>();
    const authService = mock<AuthService>({ ability });

    const sdlSecretsService = mock<SdlSecretsService>();
    if (input?.openStoredError) sdlSecretsService.openStored.mockRejectedValue(input.openStoredError);
    else sdlSecretsService.openStored.mockResolvedValue(input?.opened ?? {});

    const logger = mock<ReturnType<CreateLogger>>();
    const service = new SdlSecretsInheritanceService(deploymentSettingRepository, authService, sdlSecretsService, () => logger);

    return { service, deploymentSettingRepository, scoped, ability, sdlSecretsService, logger };
  }
});
