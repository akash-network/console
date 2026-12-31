import type { JwtTokenPayload } from "@akashnetwork/chain-sdk";
import { type Provider, ProviderSnapshot } from "@akashnetwork/database/dbSchemas/akash";
import type { ProviderAttributesSchema } from "@akashnetwork/http-sdk";
import { faker } from "@faker-js/faker";
import { AxiosError } from "axios";
import createError, { type HttpError } from "http-errors";
import { Ok } from "ts-results";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mock, type MockProxy } from "vitest-mock-extended";

import { cacheEngine } from "@src/caching/helpers";
import MemoryCacheEngine from "@src/caching/memoryCacheEngine";
import type { CreateLogger } from "@src/core";
import type { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { AUDITOR } from "@src/deployment/config/provider.config";
import type { ProviderVerificationListView, ProviderVerificationView } from "@src/provider/provider-verification/provider-verification.schema";
import type { ProviderVerificationService } from "@src/provider/provider-verification/provider-verification.service";
import type { ProviderVerificationReadinessService } from "@src/provider/provider-verification/provider-verification-readiness.service";
import { fromProviderInventory, type ProviderStatus } from "@src/utils/map/provider-status";
import { createLeaseStatus } from "../../../../test/seeders/lease-status.seeder";
import { createProviderSeed, createProviderWithAttributeSignatures } from "../../../../test/seeders/provider.seeder";
import { createProviderStatus } from "../../../../test/seeders/provider-state.seeder";
import { createUserWallet } from "../../../../test/seeders/user-wallet.seeder";
import type { ProviderRepository } from "../../repositories/provider/provider.repository";
import type { AuditorService } from "../auditors/auditors.service";
import type { ProviderAttributesSchemaService } from "../provider-attributes-schema/provider-attributes-schema.service";
import type { ProviderGpuDriverService } from "../provider-gpu-driver/provider-gpu-driver.service";
import { ProviderInventoryDelegationService } from "../provider-inventory-delegation/provider-inventory-delegation.service";
import type { ProviderInventoryHttpService } from "../provider-inventory-http/provider-inventory-http.service";
import type { ProviderInventoryStatusService } from "../provider-inventory-status/provider-inventory-status.service";
import type { ProviderJwtTokenService } from "../provider-jwt-token/provider-jwt-token.service";
import { isManifestInvalid, ProviderService } from "./provider.service";
import type { ProviderProxyService } from "./provider-proxy.service";

import { mockConfigService } from "@test/mocks/config-service.mock";

const schemaDetail = { key: "test", type: "string" as const, required: false, description: "test", values: null };
const providerAttributeSchemaStub: ProviderAttributesSchema = {
  host: schemaDetail,
  email: schemaDetail,
  organization: schemaDetail,
  website: schemaDetail,
  tier: schemaDetail,
  "status-page": schemaDetail,
  "location-region": schemaDetail,
  country: schemaDetail,
  city: schemaDetail,
  timezone: schemaDetail,
  "location-type": schemaDetail,
  "hosting-provider": schemaDetail,
  "hardware-cpu": schemaDetail,
  "hardware-cpu-arch": schemaDetail,
  "hardware-gpu": schemaDetail,
  "hardware-gpu-model": schemaDetail,
  "hardware-disk": schemaDetail,
  "hardware-memory": schemaDetail,
  "network-provider": schemaDetail,
  "network-speed-up": schemaDetail,
  "network-speed-down": schemaDetail,
  "feat-persistent-storage": schemaDetail,
  "feat-persistent-storage-type": schemaDetail,
  "workload-support-chia": schemaDetail,
  "workload-support-chia-capabilities": schemaDetail,
  "feat-endpoint-ip": schemaDetail,
  "feat-endpoint-custom-domain": schemaDetail
};

function axiosErrorWithStatus(status: number) {
  const error = new AxiosError(`Request failed with status code ${status}`);
  error.response = { status, statusText: "", data: "", headers: {}, config: {} as any };
  return error;
}

describe(ProviderService.name, () => {
  it("names its logger after the service", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: ProviderService.name });
  });

  describe("sendManifest", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("should send manifest successfully on first attempt", async () => {
      const { service, jwtTokenService, providerRepository, providerProxyService } = setup();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();
      const dseq = faker.string.numeric(6);
      const manifest = '{"quantity":{"val":"1"}}';
      const jwtToken = faker.string.alphanumeric(32);

      const leases: JwtTokenPayload["leases"] = {
        access: "granular",
        permissions: [{ provider: provider.owner, access: "scoped", scope: ["send-manifest"] }]
      };

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      jwtTokenService.generateJwtToken.mockResolvedValue(Ok(jwtToken));
      jwtTokenService.getGranularLeases.mockReturnValue(leases);
      providerProxyService.request.mockResolvedValue({ success: true });

      const result = await service.sendManifest({
        provider: provider.owner,
        dseq,
        manifest,
        auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
      });

      expect(providerRepository.findActiveByAddress).toHaveBeenCalledWith(provider.owner);
      expect(jwtTokenService.generateJwtToken).toHaveBeenCalledWith({
        walletId: wallet.id,
        leases
      });
      expect(providerProxyService.request).toHaveBeenCalledWith(`/deployment/${dseq}/manifest`, {
        method: "PUT",
        body: '{"size":{"val":"1"}}',
        auth: { type: "jwt", token: jwtToken },
        providerIdentity: {
          owner: provider.owner,
          hostUri: provider.hostUri
        },
        timeout: 15_000
      });
      expect(result).toEqual({ success: true });
    });

    it("should retry on lease not found error and succeed", async () => {
      const { service, jwtTokenService, providerRepository, providerProxyService } = setup();

      vi.useFakeTimers();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();
      const dseq = faker.string.numeric(6);
      const manifest = '{"quantity":{"val":"1"}}';
      const jwtToken = faker.string.alphanumeric(32);

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      jwtTokenService.generateJwtToken.mockResolvedValue(Ok(jwtToken));

      const axiosError = new AxiosError("no lease for deployment");
      axiosError.response = { data: "no lease for deployment" } as any;

      providerProxyService.request.mockRejectedValueOnce(axiosError).mockResolvedValueOnce({ success: true });

      const result = service.sendManifest({
        provider: provider.owner,
        dseq,
        manifest,
        auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
      });
      await vi.runAllTimersAsync();

      await expect(result).resolves.toEqual({ success: true });
      expect(providerProxyService.request).toHaveBeenCalledTimes(2);
    });

    it("should throw error when provider not found", async () => {
      const { service, providerRepository } = setup();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();
      const dseq = faker.string.numeric(6);
      const manifest = '{"quantity":{"val":"1"}}';

      providerRepository.findActiveByAddress.mockResolvedValue(null);

      await expect(
        service.sendManifest({
          provider: provider.owner,
          dseq,
          manifest,
          auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
        })
      ).rejects.toThrow(`Provider ${provider.owner} not found`);
    });

    it("should throw error after max retries", async () => {
      const { service, jwtTokenService, providerRepository, providerProxyService } = setup();

      vi.useFakeTimers();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();
      const dseq = faker.number.int({ min: 1, max: 1000 }).toString();
      const manifest = '{"quantity":{"val":"1"}}';
      const jwtToken = faker.string.alphanumeric(32);

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      jwtTokenService.generateJwtToken.mockResolvedValue(Ok(jwtToken));

      const axiosError = new AxiosError(
        "no lease for deployment",
        "404",
        undefined,
        {},
        {
          status: 400,
          statusText: "Bad Request",
          data: "no lease for deployment",
          headers: {},
          config: {} as any
        }
      );
      providerProxyService.request.mockRejectedValue(axiosError);
      const result = service
        .sendManifest({
          provider: provider.owner,
          dseq,
          manifest,
          auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
        })
        .catch(error => ({ error }));

      await vi.runAllTimersAsync();
      const { error } = (await result) as { error: Error };
      expect(error.message).toContain("no lease for deployment");

      expect(providerProxyService.request).toHaveBeenCalledTimes(3);
    }, 15000);

    it("should throw error immediately for non-lease errors", async () => {
      const { service, jwtTokenService, providerRepository, providerProxyService } = setup();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();
      const dseq = faker.number.int({ min: 1, max: 1000 }).toString();
      const manifest = '{"quantity":{"val":"1"}}';
      const jwtToken = faker.string.alphanumeric(32);

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      jwtTokenService.generateJwtToken.mockResolvedValue(Ok(jwtToken));

      const axiosError = new AxiosError(
        "network error",
        "500",
        undefined,
        {},
        {
          status: 500,
          statusText: "Internal Server Error",
          data: "network error",
          headers: {},
          config: {} as any
        }
      );
      providerProxyService.request.mockRejectedValue(axiosError);

      await expect(
        service.sendManifest({
          provider: provider.owner,
          dseq,
          manifest,
          auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
        })
      ).rejects.toThrow("Provider service is temporarily unavailable");

      expect(providerProxyService.request).toHaveBeenCalledTimes(1);
    });

    it("should convert AxiosError with 422 status to HTTP error", async () => {
      const { service, jwtTokenService, providerRepository, providerProxyService } = setup();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();
      const dseq = faker.string.numeric(6);
      const manifest = '{"quantity":{"val":"1"}}';
      const jwtToken = faker.string.alphanumeric(32);

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      jwtTokenService.generateJwtToken.mockResolvedValue(Ok(jwtToken));

      const axiosError = new AxiosError("Request failed with status code 422");
      axiosError.response = {
        status: 422,
        statusText: "Unprocessable Entity",
        data: { message: "Manifest validation failed" },
        headers: {},
        config: {} as any
      };
      providerProxyService.request.mockRejectedValue(axiosError);

      await expect(
        service.sendManifest({
          provider: provider.owner,
          dseq,
          manifest,
          auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
        })
      ).rejects.toMatchObject({
        status: 422,
        message: "Manifest validation failed"
      });

      expect(providerProxyService.request).toHaveBeenCalledTimes(1);
    });

    it("should convert AxiosError with 400 status to HTTP error", async () => {
      const { service, jwtTokenService, providerRepository, providerProxyService } = setup();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();
      const dseq = faker.string.numeric(6);
      const manifest = '{"quantity":{"val":"1"}}';
      const jwtToken = faker.string.alphanumeric(32);

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      jwtTokenService.generateJwtToken.mockResolvedValue(Ok(jwtToken));

      const axiosError = new AxiosError("Request failed with status code 400");
      axiosError.response = {
        status: 400,
        statusText: "Bad Request",
        data: "Invalid manifest format",
        headers: {},
        config: {} as any
      };
      providerProxyService.request.mockRejectedValue(axiosError);

      await expect(
        service.sendManifest({
          provider: provider.owner,
          dseq,
          manifest,
          auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
        })
      ).rejects.toMatchObject({
        status: 400,
        message: "Invalid manifest format"
      });

      expect(providerProxyService.request).toHaveBeenCalledTimes(1);
    });

    it("logs nothing about the provider's version when the first push goes through", async () => {
      const { service, providerRepository, providerProxyService, logger } = setup();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      providerProxyService.request.mockResolvedValue({ success: true });

      await service.sendManifest({
        provider: provider.owner,
        dseq: faker.string.numeric(6),
        manifest: '{"quantity":{"val":"1"}}',
        auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
      });

      expect(logger.info).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("keeps a refusal that carries the version text under another status as an ordinary provider error", async () => {
      const { service, providerRepository, providerProxyService, logger } = setup();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      providerProxyService.request.mockRejectedValue(staleVersionRefusal({ status: 400 }));

      await expect(
        service.sendManifest({
          provider: provider.owner,
          dseq: faker.string.numeric(6),
          manifest: '{"quantity":{"val":"1"}}',
          auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
        })
      ).rejects.toMatchObject({ status: 400 });

      expect(providerProxyService.request).toHaveBeenCalledTimes(1);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("rethrows a request that got no answer from the provider unchanged", async () => {
      const { service, providerRepository, providerProxyService } = setup();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();
      const unanswered = new AxiosError("socket hang up");

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      providerProxyService.request.mockRejectedValue(unanswered);

      await expect(
        service.sendManifest({
          provider: provider.owner,
          dseq: faker.string.numeric(6),
          manifest: '{"quantity":{"val":"1"}}',
          auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
        })
      ).rejects.toBe(unanswered);

      expect(providerProxyService.request).toHaveBeenCalledTimes(1);
    });

    it("retries when the provider has not registered the deployment's version yet and succeeds once it has", async () => {
      const { service, jwtTokenService, providerRepository, providerProxyService } = setup();

      vi.useFakeTimers();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      jwtTokenService.generateJwtToken.mockResolvedValue(Ok(faker.string.alphanumeric(32)));
      providerProxyService.request.mockRejectedValueOnce(staleVersionRefusal()).mockResolvedValueOnce({ success: true });

      const result = service.sendManifest({
        provider: provider.owner,
        dseq: faker.string.numeric(6),
        manifest: '{"quantity":{"val":"1"}}',
        auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
      });
      await vi.runAllTimersAsync();

      await expect(result).resolves.toEqual({ success: true });
      expect(providerProxyService.request).toHaveBeenCalledTimes(2);
    });

    it("logs that the provider caught up when a retried push goes through", async () => {
      const { service, jwtTokenService, providerRepository, providerProxyService, logger } = setup();

      vi.useFakeTimers();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();
      const dseq = faker.string.numeric(6);

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      jwtTokenService.generateJwtToken.mockResolvedValue(Ok(faker.string.alphanumeric(32)));
      providerProxyService.request.mockRejectedValueOnce(staleVersionRefusal()).mockResolvedValueOnce({ success: true });

      const result = service.sendManifest({
        provider: provider.owner,
        dseq,
        manifest: '{"quantity":{"val":"1"}}',
        auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
      });
      await vi.runAllTimersAsync();
      await result;

      expect(logger.info).toHaveBeenCalledWith({
        event: "PROVIDER_MANIFEST_VERSION_CAUGHT_UP",
        provider: provider.owner,
        hostUri: provider.hostUri,
        dseq,
        attempts: 2
      });
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("answers 409 with guidance and a stable code once the provider keeps refusing the deployment's version", async () => {
      const { service, jwtTokenService, providerRepository, providerProxyService } = setup();

      vi.useFakeTimers();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      jwtTokenService.generateJwtToken.mockResolvedValue(Ok(faker.string.alphanumeric(32)));
      providerProxyService.request.mockRejectedValue(staleVersionRefusal());

      const result = service
        .sendManifest({
          provider: provider.owner,
          dseq: faker.string.numeric(6),
          manifest: '{"quantity":{"val":"1"}}',
          auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
        })
        .catch(error => ({ error }));
      await vi.runAllTimersAsync();
      const { error } = (await result) as { error: HttpError };

      expect(error).toMatchObject({
        status: 409,
        errorCode: "provider_manifest_version_stale",
        message:
          "Your update was accepted, but the provider has not picked it up yet. Wait a minute and try again. If it keeps failing, change any other value (such as an environment variable) along with your change so the provider receives a fresh update, or contact support."
      });
      expect(providerProxyService.request).toHaveBeenCalledTimes(3);
    });

    it("logs the provider catching up once when it goes on answering pushes with an empty body", async () => {
      const { service, providerRepository, providerProxyService, logger } = setup();

      vi.useFakeTimers();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      providerProxyService.request.mockRejectedValueOnce(staleVersionRefusal()).mockResolvedValue("");

      const result = service.sendManifest({
        provider: provider.owner,
        dseq: faker.string.numeric(6),
        manifest: '{"quantity":{"val":"1"}}',
        auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
      });
      await vi.runAllTimersAsync();
      await result;

      expect(providerProxyService.request).toHaveBeenCalledTimes(3);
      expect(logger.info).toHaveBeenCalledTimes(1);
    });

    it("logs which provider is still on the previous version once the retries run out", async () => {
      const { service, jwtTokenService, providerRepository, providerProxyService, logger } = setup();

      vi.useFakeTimers();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();
      const dseq = faker.string.numeric(6);

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      jwtTokenService.generateJwtToken.mockResolvedValue(Ok(faker.string.alphanumeric(32)));
      providerProxyService.request.mockRejectedValue(staleVersionRefusal());

      const result = service
        .sendManifest({
          provider: provider.owner,
          dseq,
          manifest: '{"quantity":{"val":"1"}}',
          auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
        })
        .catch(error => ({ error }));
      await vi.runAllTimersAsync();
      await result;

      expect(logger.warn).toHaveBeenCalledWith({
        event: "PROVIDER_MANIFEST_VERSION_STALE",
        provider: provider.owner,
        hostUri: provider.hostUri,
        dseq,
        attempts: 3
      });
    });

    it("answers 422 once, with a stable code and the provider's reason, when the provider refuses the manifest itself as invalid", async () => {
      const { service, providerRepository, providerProxyService } = setup();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      providerProxyService.request.mockRejectedValue(invalidManifestRefusal());

      const error = await service
        .sendManifest({
          provider: provider.owner,
          dseq: faker.string.numeric(6),
          manifest: '{"quantity":{"val":"1"}}',
          auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
        })
        .catch(error => error);

      expect(error).toMatchObject({
        status: 422,
        errorCode: "provider_manifest_invalid",
        data: { reason: "invalid manifest: zero global services" },
        message: `Provider ${provider.owner} refused the manifest (invalid manifest: zero global services). Sending it again cannot help: correct the SDL and update the deployment.`
      });
      expect(isManifestInvalid(error)).toBe(true);
      expect(providerProxyService.request).toHaveBeenCalledTimes(1);
    });

    it("logs which provider refused the manifest as invalid and why", async () => {
      const { service, providerRepository, providerProxyService, logger } = setup();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();
      const dseq = faker.string.numeric(6);

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      providerProxyService.request.mockRejectedValue(invalidManifestRefusal());

      await service
        .sendManifest({
          provider: provider.owner,
          dseq,
          manifest: '{"quantity":{"val":"1"}}',
          auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
        })
        .catch(() => undefined);

      expect(logger.warn).toHaveBeenCalledWith({
        event: "PROVIDER_MANIFEST_INVALID",
        provider: provider.owner,
        hostUri: provider.hostUri,
        dseq,
        reason: "invalid manifest: zero global services"
      });
    });

    it.each([
      { case: "carries the invalid manifest text under another status", status: 400, body: "invalid manifest: zero global services\n" },
      { case: "mentions an invalid manifest anywhere but at its start", status: 422, body: "provider says invalid manifest: zero global services\n" }
    ])("keeps a refusal that $case as an ordinary provider error", async ({ status, body }) => {
      const { service, providerRepository, providerProxyService } = setup();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      providerProxyService.request.mockRejectedValue(invalidManifestRefusal({ status, body }));

      const error = await service
        .sendManifest({
          provider: provider.owner,
          dseq: faker.string.numeric(6),
          manifest: '{"quantity":{"val":"1"}}',
          auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
        })
        .catch(error => error);

      expect(error).toMatchObject({ status, message: body });
      expect(isManifestInvalid(error)).toBe(false);
    });

    it.each([502, 503, 504])("passes status %i through so an unreachable provider is not reported as a console fault", async upstreamStatus => {
      const { service, jwtTokenService, providerRepository, providerProxyService } = setup();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();
      const unavailableMessage = `Provider ${provider.hostUri} is temporarily unavailable`;

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      jwtTokenService.generateJwtToken.mockResolvedValue(Ok(faker.string.alphanumeric(32)));

      const axiosError = new AxiosError(`Request failed with status code ${upstreamStatus}`);
      axiosError.response = {
        status: upstreamStatus,
        statusText: "Service Unavailable",
        data: unavailableMessage,
        headers: {},
        config: {} as any
      };
      providerProxyService.request.mockRejectedValue(axiosError);

      await expect(
        service.sendManifest({
          provider: provider.owner,
          dseq: faker.string.numeric(6),
          manifest: '{"quantity":{"val":"1"}}',
          auth: await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
        })
      ).rejects.toMatchObject({
        status: upstreamStatus,
        message: unavailableMessage
      });

      expect(providerProxyService.request).toHaveBeenCalledTimes(1);
    });
  });

  describe("getLeaseStatus", () => {
    it("should get lease status successfully", async () => {
      const { service, jwtTokenService, providerRepository, providerProxyService } = setup();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();
      const dseq = faker.string.numeric(6);
      const gseq = faker.number.int({ min: 1, max: 10 });
      const oseq = faker.number.int({ min: 1, max: 10 });
      const jwtToken = faker.string.alphanumeric(32);

      const leaseStatus = createLeaseStatus();

      const leases: JwtTokenPayload["leases"] = {
        access: "granular",
        permissions: [{ provider: provider.owner, access: "scoped", scope: ["status"] }]
      };

      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      jwtTokenService.generateJwtToken.mockResolvedValue(Ok(jwtToken));
      jwtTokenService.getGranularLeases.mockReturnValue(leases);
      providerProxyService.request.mockResolvedValue(leaseStatus);

      const result = await service.getLeaseStatus(
        provider.owner,
        dseq,
        gseq,
        oseq,
        await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner })
      );

      expect(providerRepository.findActiveByAddress).toHaveBeenCalledWith(provider.owner);
      expect(jwtTokenService.generateJwtToken).toHaveBeenCalledWith({
        walletId: wallet.id,
        leases
      });
      expect(providerProxyService.request).toHaveBeenCalledWith(`/lease/${dseq}/${gseq}/${oseq}/status`, {
        method: "GET",
        auth: { type: "jwt", token: jwtToken },
        providerIdentity: {
          owner: provider.owner,
          hostUri: provider.hostUri
        },
        timeout: 15000
      });
      expect(result).toEqual(leaseStatus);
    });

    it("should throw error when provider not found", async () => {
      const { service, providerRepository } = setup();

      const provider = createProviderSeed() as unknown as Provider;
      const wallet = createUserWallet();
      const dseq = faker.string.numeric(6);
      const gseq = faker.number.int({ min: 1, max: 10 });
      const oseq = faker.number.int({ min: 1, max: 10 });

      providerRepository.findActiveByAddress.mockResolvedValue(null);

      await expect(
        service.getLeaseStatus(provider.owner, dseq, gseq, oseq, await service.toProviderAuth({ walletId: wallet.id, provider: provider.owner }))
      ).rejects.toThrow(`Provider ${provider.owner} not found`);
    });
  });

  describe("assertReachable", () => {
    it("dials the provider's public version endpoint without credentials", async () => {
      const { service, providerRepository, providerProxyService } = setup();
      const provider = createProviderSeed() as unknown as Provider;
      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      providerProxyService.request.mockResolvedValue({});

      await service.assertReachable(provider.owner);

      expect(providerProxyService.request).toHaveBeenCalledWith("/version", {
        method: "GET",
        providerIdentity: { owner: provider.owner, hostUri: provider.hostUri },
        timeout: 5_000
      });
    });

    it("treats an answer the provider gave, even a 404, as reachable", async () => {
      const { service, providerRepository, providerProxyService } = setup();
      const provider = createProviderSeed() as unknown as Provider;
      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      providerProxyService.request.mockRejectedValue(axiosErrorWithStatus(404));

      await expect(service.assertReachable(provider.owner)).resolves.toBeUndefined();
    });

    it.each([400, 495, 502, 503, 504])("refuses with provider_unreachable when provider-proxy answers %i", async status => {
      const { service, providerRepository, providerProxyService } = setup();
      const provider = createProviderSeed() as unknown as Provider;
      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      providerProxyService.request.mockRejectedValue(axiosErrorWithStatus(status));

      await expect(service.assertReachable(provider.owner)).rejects.toMatchObject({
        status: 502,
        errorCode: "provider_unreachable",
        message: `Provider ${provider.hostUri} could not be reached, so no lease was created. Choose another bid or try again later.`
      });
    });

    it("lets a failure to get any answer from provider-proxy through unchanged", async () => {
      const { service, providerRepository, providerProxyService } = setup();
      const provider = createProviderSeed() as unknown as Provider;
      const failure = new AxiosError("connect ECONNREFUSED", "ECONNREFUSED");
      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      providerProxyService.request.mockRejectedValue(failure);

      await expect(service.assertReachable(provider.owner)).rejects.toBe(failure);
    });

    it("answers 404 without dialling for a provider it does not know", async () => {
      const { service, providerRepository, providerProxyService } = setup();
      providerRepository.findActiveByAddress.mockResolvedValue(null);

      await expect(service.assertReachable("akash1unknown")).rejects.toMatchObject({ status: 404, message: "Provider akash1unknown not found" });
      expect(providerProxyService.request).not.toHaveBeenCalled();
    });

    it("lets an error that is not a dial failure through unchanged", async () => {
      const { service, providerRepository, providerProxyService } = setup();
      const provider = createProviderSeed() as unknown as Provider;
      const failure = new Error("boom");
      providerRepository.findActiveByAddress.mockResolvedValue(provider);
      providerProxyService.request.mockRejectedValue(failure);

      await expect(service.assertReachable(provider.owner)).rejects.toBe(failure);
    });
  });

  describe("getProviderList", () => {
    beforeEach(() => {
      cacheEngine.clearAllKeyInCache();
    });

    it("should prefer online provider when multiple providers share the same hostUri", async () => {
      const { service, providerRepository, auditorsService, providerAttributesSchemaService } = setup();

      const sharedHostUri = "https://provider.example.com:8443";
      const offlineProvider = { ...createProviderWithAttributeSignatures(AUDITOR), hostUri: sharedHostUri, isOnline: false } as unknown as Provider;
      const onlineProvider = { ...createProviderWithAttributeSignatures(AUDITOR), hostUri: sharedHostUri, isOnline: true } as unknown as Provider;

      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([offlineProvider, onlineProvider]);
      providerRepository.getProviderWithNodes.mockResolvedValue([]);
      auditorsService.getAuditors.mockResolvedValue([]);
      providerAttributesSchemaService.getProviderAttributesSchema.mockResolvedValue(providerAttributeSchemaStub);

      const result = await service.getProviderList();

      expect(result).toHaveLength(1);
      expect(result[0].owner).toBe(onlineProvider.owner);
    });

    it("should prefer newest provider when multiple online providers share the same hostUri", async () => {
      const { service, providerRepository, auditorsService, providerAttributesSchemaService } = setup();

      const sharedHostUri = "https://provider.example.com:8443";
      const olderOnline = {
        ...createProviderWithAttributeSignatures(AUDITOR),
        hostUri: sharedHostUri,
        isOnline: true,
        createdHeight: 100
      } as unknown as Provider;
      const newerOnline = {
        ...createProviderWithAttributeSignatures(AUDITOR),
        hostUri: sharedHostUri,
        isOnline: true,
        createdHeight: 200
      } as unknown as Provider;

      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([olderOnline, newerOnline]);
      providerRepository.getProviderWithNodes.mockResolvedValue([]);
      auditorsService.getAuditors.mockResolvedValue([]);
      providerAttributesSchemaService.getProviderAttributesSchema.mockResolvedValue(providerAttributeSchemaStub);

      const result = await service.getProviderList();

      expect(result).toHaveLength(1);
      expect(result[0].owner).toBe(newerOnline.owner);
    });

    it("should deduplicate providers with the same hostUri", async () => {
      const { service, providerRepository, auditorsService, providerAttributesSchemaService } = setup();

      const sharedHostUri = "https://provider.example.com:8443";
      const provider1 = { ...createProviderWithAttributeSignatures(AUDITOR), hostUri: sharedHostUri, isOnline: false } as unknown as Provider;
      const provider2 = { ...createProviderWithAttributeSignatures(AUDITOR), hostUri: sharedHostUri, isOnline: false } as unknown as Provider;

      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([provider1, provider2]);
      providerRepository.getProviderWithNodes.mockResolvedValue([]);
      auditorsService.getAuditors.mockResolvedValue([]);
      providerAttributesSchemaService.getProviderAttributesSchema.mockResolvedValue(providerAttributeSchemaStub);

      const result = await service.getProviderList();

      expect(result).toHaveLength(1);
    });

    it("returns a stable null verification field while AEP-86 is disabled", async () => {
      const { service, providerRepository, auditorsService, providerAttributesSchemaService, providerVerificationService } = setup();
      const provider = createProviderWithAttributeSignatures(AUDITOR) as unknown as Provider;
      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([provider]);
      providerRepository.getProviderWithNodes.mockResolvedValue([]);
      auditorsService.getAuditors.mockResolvedValue([]);
      providerAttributesSchemaService.getProviderAttributesSchema.mockResolvedValue(providerAttributeSchemaStub);

      const result = await service.getProviderList();

      expect(result[0].verification).toBeNull();
      expect(providerVerificationService.getSummaries).not.toHaveBeenCalled();
      expect(providerVerificationService.getViews).not.toHaveBeenCalled();
    });

    it("batch-attaches indexed verification when AEP-86 is enabled", async () => {
      const { service, providerRepository, auditorsService, providerAttributesSchemaService, providerVerificationService } = setup({
        verificationEnabled: true
      });
      const provider = createProviderWithAttributeSignatures(AUDITOR) as unknown as Provider;
      const verification = { provider: provider.owner } as ProviderVerificationListView;
      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([provider]);
      providerRepository.getProviderWithNodes.mockResolvedValue([]);
      auditorsService.getAuditors.mockResolvedValue([]);
      providerAttributesSchemaService.getProviderAttributesSchema.mockResolvedValue(providerAttributeSchemaStub);
      providerVerificationService.getSummaries.mockResolvedValue(new Map([[provider.owner, verification]]));

      const result = await service.getProviderList();

      expect(providerVerificationService.getSummaries).toHaveBeenCalledWith([provider.owner]);
      expect(providerVerificationService.getViews).not.toHaveBeenCalled();
      expect(result[0].verification).toBe(verification);
    });

    it("returns null verification while the indexer is behind the connected chain", async () => {
      const { service, providerRepository, auditorsService, providerAttributesSchemaService, providerVerificationService, providerVerificationReadiness } =
        setup({ verificationEnabled: true, verificationReady: false });
      const provider = createProviderWithAttributeSignatures(AUDITOR) as unknown as Provider;
      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([provider]);
      providerRepository.getProviderWithNodes.mockResolvedValue([]);
      auditorsService.getAuditors.mockResolvedValue([]);
      providerAttributesSchemaService.getProviderAttributesSchema.mockResolvedValue(providerAttributeSchemaStub);

      const result = await service.getProviderList();

      expect(providerVerificationReadiness.isReady).toHaveBeenCalledOnce();
      expect(providerVerificationService.getSummaries).not.toHaveBeenCalled();
      expect(result[0].verification).toBeNull();
    });

    it("attaches verification immediately after indexer readiness recovers", async () => {
      const { service, providerRepository, auditorsService, providerAttributesSchemaService, providerVerificationService, providerVerificationReadiness } =
        setup({ verificationEnabled: true });
      const provider = createProviderWithAttributeSignatures(AUDITOR) as unknown as Provider;
      const verification = { provider: provider.owner } as ProviderVerificationListView;
      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([provider]);
      providerRepository.getProviderWithNodes.mockResolvedValue([]);
      auditorsService.getAuditors.mockResolvedValue([]);
      providerAttributesSchemaService.getProviderAttributesSchema.mockResolvedValue(providerAttributeSchemaStub);
      providerVerificationReadiness.isReady.mockResolvedValueOnce(false).mockResolvedValue(true);
      providerVerificationService.getSummaries.mockResolvedValue(new Map([[provider.owner, verification]]));

      const beforeRecovery = await service.getProviderList();
      const afterRecovery = await service.getProviderList();

      expect(beforeRecovery[0].verification).toBeNull();
      expect(afterRecovery[0].verification).toBe(verification);
      expect(providerRepository.getWithAttributesAndAuditors).toHaveBeenCalledOnce();
      expect(providerVerificationService.getSummaries).toHaveBeenCalledOnce();
    });
  });

  describe("getProviderListByAddresses", () => {
    it("should return mapped providers for given addresses", async () => {
      const { service, providerRepository, auditorsService, providerAttributesSchemaService } = setup();

      const provider1 = createProviderWithAttributeSignatures(AUDITOR) as unknown as Provider;
      const provider2 = createProviderWithAttributeSignatures(AUDITOR) as unknown as Provider;
      const addresses = [provider1.owner, provider2.owner];

      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([provider1, provider2]);
      providerRepository.getProviderWithNodes.mockResolvedValue([]);
      auditorsService.getAuditors.mockResolvedValue([]);
      providerAttributesSchemaService.getProviderAttributesSchema.mockResolvedValue(providerAttributeSchemaStub);

      const result = await service.getProviderListByAddresses(addresses);

      expect(providerRepository.getWithAttributesAndAuditors).toHaveBeenCalledWith({ trial: false, addresses });
      expect(providerRepository.getProviderWithNodes).toHaveBeenCalledWith({ addresses });
      expect(result).toHaveLength(2);
      expect(result.map(p => p.owner)).toEqual([provider1.owner, provider2.owner]);
    });

    it("should pass trial flag to repository", async () => {
      const { service, providerRepository, auditorsService, providerAttributesSchemaService } = setup();

      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([]);
      providerRepository.getProviderWithNodes.mockResolvedValue([]);
      auditorsService.getAuditors.mockResolvedValue([]);
      providerAttributesSchemaService.getProviderAttributesSchema.mockResolvedValue(providerAttributeSchemaStub);

      await service.getProviderListByAddresses(["addr1"], true);

      expect(providerRepository.getWithAttributesAndAuditors).toHaveBeenCalledWith({ trial: true, addresses: ["addr1"] });
    });

    it("should deduplicate providers with the same owner", async () => {
      const { service, providerRepository, auditorsService, providerAttributesSchemaService } = setup();

      const provider1 = createProviderWithAttributeSignatures(AUDITOR) as unknown as Provider;
      const provider2 = { ...createProviderWithAttributeSignatures(AUDITOR), owner: provider1.owner } as unknown as Provider;

      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([provider1, provider2]);
      providerRepository.getProviderWithNodes.mockResolvedValue([]);
      auditorsService.getAuditors.mockResolvedValue([]);
      providerAttributesSchemaService.getProviderAttributesSchema.mockResolvedValue(providerAttributeSchemaStub);

      const result = await service.getProviderListByAddresses([provider1.owner]);

      expect(result).toHaveLength(1);
      expect(result[0].owner).toBe(provider1.owner);
    });

    it("should return empty array when no providers match", async () => {
      const { service, providerRepository, auditorsService, providerAttributesSchemaService } = setup();

      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([]);
      providerRepository.getProviderWithNodes.mockResolvedValue([]);
      auditorsService.getAuditors.mockResolvedValue([]);
      providerAttributesSchemaService.getProviderAttributesSchema.mockResolvedValue(providerAttributeSchemaStub);

      const result = await service.getProviderListByAddresses(["unknown-addr"]);

      expect(result).toEqual([]);
    });
  });

  function invalidManifestRefusal(input?: { status?: number; body?: string }) {
    const status = input?.status ?? 422;
    const axiosError = new AxiosError(`Request failed with status code ${status}`);
    axiosError.response = {
      status,
      statusText: "Unprocessable Entity",
      data: input?.body ?? "invalid manifest: zero global services\n",
      headers: {},
      config: {} as any
    };
    return axiosError;
  }

  function staleVersionRefusal(input?: { status?: number }) {
    const status = input?.status ?? 422;
    const axiosError = new AxiosError(`Request failed with status code ${status}`);
    axiosError.response = {
      status,
      statusText: "Unprocessable Entity",
      data: "manifest version validation failed\n",
      headers: {},
      config: {} as any
    };
    return axiosError;
  }

  describe("when the provider inventory flag is on", () => {
    beforeEach(() => {
      MemoryCacheEngine.clearAllCaches();
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("lists every provider with its off-chain fields from provider inventory", async () => {
      const { service, providerRepository, providerInventoryStatusService, featureFlagsService } = setup({ isProviderInventoryEnabled: true });
      const provider = aProvider({ isOnline: false });
      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([provider]);
      givenStatuses(providerInventoryStatusService, { [provider.owner]: createProviderStatus({ isOnline: true, leaseCount: 42, uptime7d: 0.97 }) });

      const [listed] = await service.getProviderList();

      expect(listed).toMatchObject({ owner: provider.owner, isOnline: true, leaseCount: 42, uptime7d: 0.97 });
      expect(providerInventoryStatusService.findStatuses).toHaveBeenCalledExactlyOnceWith();
      expect(providerRepository.getWithAttributesAndAuditors).toHaveBeenCalledWith({ trial: false, limit: 200, offset: 0 });
      expect(providerRepository.getProviderWithNodes).not.toHaveBeenCalled();
      expect(featureFlagsService.isEnabled).toHaveBeenCalledWith(FeatureFlags.PROVIDER_INVENTORY_PROVIDERS);
    });

    it("keeps the provider provider inventory reports online when several share a host", async () => {
      const { service, providerRepository, providerInventoryStatusService } = setup({ isProviderInventoryEnabled: true });
      const hostUri = "https://provider.example.com:8443";
      const reachable = aProvider({ hostUri, isOnline: false, createdHeight: 100 });
      const unreachable = aProvider({ hostUri, isOnline: true, createdHeight: 200 });
      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([reachable, unreachable]);
      givenStatuses(providerInventoryStatusService, {
        [reachable.owner]: createProviderStatus({ isOnline: true }),
        [unreachable.owner]: createProviderStatus({ isOnline: false })
      });

      const providers = await service.getProviderList();

      expect(providers.map(provider => provider.owner)).toEqual([reachable.owner]);
    });

    it("keeps the newest of the providers sharing a host that provider inventory reports alike", async () => {
      const { service, providerRepository, providerInventoryStatusService } = setup({ isProviderInventoryEnabled: true });
      const hostUri = "https://provider.example.com:8443";
      const older = aProvider({ hostUri, createdHeight: 100 });
      const newer = aProvider({ hostUri, createdHeight: 200 });
      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([older, newer]);
      givenStatuses(providerInventoryStatusService, {});

      const providers = await service.getProviderList();

      expect(providers.map(provider => provider.owner)).toEqual([newer.owner]);
    });

    it("reads every page of providers from the chain database", async () => {
      const { service, providerRepository, providerInventoryStatusService } = setup({ isProviderInventoryEnabled: true });
      const firstPage = Array.from({ length: 200 }, () => aProvider());
      const lastProvider = aProvider();
      providerRepository.getWithAttributesAndAuditors.mockResolvedValueOnce(firstPage).mockResolvedValueOnce([lastProvider]);
      givenStatuses(providerInventoryStatusService, {});

      const providers = await service.getProviderList(true);

      expect(providers).toHaveLength(201);
      expect(providerRepository.getWithAttributesAndAuditors).toHaveBeenNthCalledWith(2, { trial: true, limit: 200, offset: 200 });
    });

    it("falls back to the chain database's snapshots and logs the route when provider inventory fails", async () => {
      const { service, providerRepository, providerInventoryStatusService, logger } = setup({ isProviderInventoryEnabled: true });
      const provider = aProvider({ isOnline: true });
      const error = new Error("Provider inventory returned 500");
      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([provider]);
      providerRepository.getProviderWithNodes.mockResolvedValue([]);
      providerInventoryStatusService.findStatuses.mockRejectedValue(error);

      const [listed] = await service.getProviderList(false, "/v1/provider-search");

      expect(listed).toMatchObject({ owner: provider.owner, isOnline: true });
      expect(logger.warn).toHaveBeenCalledWith({ event: "PROVIDER_INVENTORY_DELEGATION_FAILED", route: "/v1/provider-search", error });
    });

    it("asks provider inventory again after serving a fallback instead of keeping the fallback", async () => {
      const { service, providerRepository, providerInventoryStatusService } = setup({ isProviderInventoryEnabled: true });
      const provider = aProvider({ isOnline: false });
      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([provider]);
      providerRepository.getProviderWithNodes.mockResolvedValue([]);
      providerInventoryStatusService.findStatuses
        .mockRejectedValueOnce(new Error("Provider inventory timed out"))
        .mockResolvedValue(() => createProviderStatus({ isOnline: true }));

      const [fallback] = await service.getProviderList();
      const [served] = await service.getProviderList();

      expect(fallback.isOnline).toBe(false);
      expect(served.isOnline).toBe(true);
    });

    it("lists the given providers with their off-chain fields from provider inventory", async () => {
      const { service, providerRepository, providerInventoryStatusService } = setup({ isProviderInventoryEnabled: true });
      const provider = aProvider({ isOnline: false });
      const duplicate = aProvider({ owner: provider.owner });
      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([provider, duplicate]);
      givenStatuses(providerInventoryStatusService, { [provider.owner]: createProviderStatus({ isOnline: true, deploymentCount: 7 }) });

      const providers = await service.getProviderListByAddresses([provider.owner], true);

      expect(providers).toHaveLength(1);
      expect(providers[0]).toMatchObject({ owner: provider.owner, isOnline: true, deploymentCount: 7 });
      expect(providerRepository.getWithAttributesAndAuditors).toHaveBeenCalledWith({ trial: true, addresses: [provider.owner] });
      expect(providerInventoryStatusService.findStatuses).toHaveBeenCalledWith([provider.owner]);
      expect(providerRepository.getProviderWithNodes).not.toHaveBeenCalled();
    });

    it("falls back to the chain database for the given providers and logs the route when provider inventory fails", async () => {
      const { service, providerRepository, providerInventoryStatusService, logger } = setup({ isProviderInventoryEnabled: true });
      const provider = aProvider({ isOnline: true });
      const error = new Error("Provider inventory returned 500");
      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([provider]);
      providerRepository.getProviderWithNodes.mockResolvedValue([]);
      providerInventoryStatusService.findStatuses.mockRejectedValue(error);

      const providers = await service.getProviderListByAddresses([provider.owner]);

      expect(providers[0]).toMatchObject({ owner: provider.owner, isOnline: true });
      expect(logger.warn).toHaveBeenCalledWith({ event: "PROVIDER_INVENTORY_DELEGATION_FAILED", route: "/v1/providers", error });
    });

    it("answers a provider's detail with its status, timeline and node architectures from provider inventory", async () => {
      const { service, providerRepository, providerInventoryStatusService } = setup({ isProviderInventoryEnabled: true });
      const provider = aProvider({ isOnline: false });
      providerRepository.getProviderByAddressWithAttributes.mockResolvedValue(provider);
      const uptime = [{ id: "2026-12-20T10:00:00.000Z", isOnline: true, checkDate: new Date("2026-12-20T10:00:00.000Z") }];
      providerInventoryStatusService.findStatusDetail.mockResolvedValue({
        status: createProviderStatus({ isOnline: true, nodes: [{ gpus: [], cpus: [{ vendor: "ARM", model: "Neoverse-N1", vcores: 64, arch: "aarch64" }] }] }),
        uptime
      });

      const detail = await service.getProvider(provider.owner);

      expect(detail).toMatchObject({ owner: provider.owner, isOnline: true, uptime, reportedCpuArchs: ["arm64"], cpuArchAgreement: "unknown" });
      expect(providerInventoryStatusService.findStatusDetail).toHaveBeenCalledWith(provider.owner);
    });

    it("answers no detail for a provider the chain does not know without asking provider inventory", async () => {
      const { service, providerRepository, providerInventoryStatusService } = setup({ isProviderInventoryEnabled: true });
      providerRepository.getProviderByAddressWithAttributes.mockResolvedValue(null);

      expect(await service.getProvider("akash1unknown")).toBeNull();
      expect(providerInventoryStatusService.findStatusDetail).not.toHaveBeenCalled();
    });

    it("falls back to the chain database's snapshots for a provider's detail and logs the route when provider inventory fails", async () => {
      const { service, providerRepository, providerInventoryStatusService, logger } = setup({ isProviderInventoryEnabled: true });
      const provider = aProvider({ isOnline: true });
      const error = new Error("Provider inventory returned 500");
      const checkDate = new Date("2026-12-20T10:00:00.000Z");
      providerRepository.getProviderByAddressWithAttributes.mockResolvedValue(provider);
      providerInventoryStatusService.findStatusDetail.mockRejectedValue(error);
      const snapshot = mock<ProviderSnapshot>({ id: "snapshot-1", isOnline: false });
      snapshot.checkDate = checkDate;
      vi.spyOn(ProviderSnapshot, "findAll").mockResolvedValue([snapshot]);
      vi.spyOn(ProviderSnapshot, "findOne").mockResolvedValue(null);

      const detail = await service.getProvider(provider.owner);

      expect(detail).toMatchObject({ owner: provider.owner, isOnline: true, uptime: [{ id: "snapshot-1", isOnline: false, checkDate }], reportedCpuArchs: [] });
      expect(logger.warn).toHaveBeenCalledWith({ event: "PROVIDER_INVENTORY_DELEGATION_FAILED", route: "/v1/providers/{address}", error });
    });

    it("never asks provider inventory while the flag is off", async () => {
      const { service, providerRepository, providerInventoryStatusService } = setup();
      providerRepository.getWithAttributesAndAuditors.mockResolvedValue([aProvider()]);
      providerRepository.getProviderWithNodes.mockResolvedValue([]);

      await service.getProviderList();
      await service.getProviderListByAddresses(["akash1provider"]);

      expect(providerInventoryStatusService.findStatuses).not.toHaveBeenCalled();
    });

    function aProvider(overrides: Partial<Provider> = {}): Provider {
      return Object.assign(createProviderWithAttributeSignatures(AUDITOR), overrides);
    }

    function givenStatuses(statusService: MockProxy<ProviderInventoryStatusService>, statusByOwner: Record<string, ProviderStatus>) {
      statusService.findStatuses.mockResolvedValue(owner => statusByOwner[owner] ?? fromProviderInventory(undefined, undefined));
    }
  });

  describe("getProvider", () => {
    beforeEach(() => {
      cacheEngine.clearAllKeyInCache();
    });

    it("attaches the same persisted verification view to provider detail", async () => {
      const { service, providerRepository, auditorsService, providerAttributesSchemaService, providerVerificationService } = setup({
        verificationEnabled: true
      });
      const provider = createProviderWithAttributeSignatures(AUDITOR) as unknown as Provider;
      const verification = { provider: provider.owner } as ProviderVerificationView;
      providerRepository.getProviderByAddressWithAttributes.mockResolvedValue(provider);
      auditorsService.getAuditors.mockResolvedValue([]);
      providerAttributesSchemaService.getProviderAttributesSchema.mockResolvedValue(providerAttributeSchemaStub);
      providerVerificationService.getViews.mockResolvedValue(new Map([[provider.owner, verification]]));
      const findSnapshots = vi.spyOn(ProviderSnapshot, "findAll").mockResolvedValue([]);
      const findSnapshot = vi.spyOn(ProviderSnapshot, "findOne").mockResolvedValue(null);

      const result = await service.getProvider(provider.owner);

      expect(result?.verification).toBe(verification);
      expect(providerVerificationService.getViews).toHaveBeenCalledWith([{ provider: provider.owner, providerDeclaredTier: result?.tier ?? null }]);
      findSnapshots.mockRestore();
      findSnapshot.mockRestore();
    });

    it("attaches verification immediately after indexer readiness recovers", async () => {
      const { service, providerRepository, auditorsService, providerAttributesSchemaService, providerVerificationService, providerVerificationReadiness } =
        setup({ verificationEnabled: true });
      const provider = createProviderWithAttributeSignatures(AUDITOR) as unknown as Provider;
      const verification = { provider: provider.owner } as ProviderVerificationView;
      providerRepository.getProviderByAddressWithAttributes.mockResolvedValue(provider);
      auditorsService.getAuditors.mockResolvedValue([]);
      providerAttributesSchemaService.getProviderAttributesSchema.mockResolvedValue(providerAttributeSchemaStub);
      providerVerificationReadiness.isReady.mockResolvedValueOnce(false).mockResolvedValue(true);
      providerVerificationService.getViews.mockResolvedValue(new Map([[provider.owner, verification]]));
      const findSnapshots = vi.spyOn(ProviderSnapshot, "findAll").mockResolvedValue([]);
      const findSnapshot = vi.spyOn(ProviderSnapshot, "findOne").mockResolvedValue(null);

      const beforeRecovery = await service.getProvider(provider.owner);
      const afterRecovery = await service.getProvider(provider.owner);

      expect(beforeRecovery?.verification).toBeNull();
      expect(afterRecovery?.verification).toBe(verification);
      expect(providerRepository.getProviderByAddressWithAttributes).toHaveBeenCalledOnce();
      expect(providerVerificationService.getViews).toHaveBeenCalledOnce();
      findSnapshots.mockRestore();
      findSnapshot.mockRestore();
    });
  });

  function setup(input: { isProviderInventoryEnabled?: boolean; verificationEnabled?: boolean; verificationReady?: boolean } = {}) {
    const { verificationEnabled = false, verificationReady = true } = input;
    const providerProxyService = mock<ProviderProxyService>();
    const providerRepository = mock<ProviderRepository>();
    const providerAttributesSchemaService = mock<ProviderAttributesSchemaService>();
    const auditorsService = mock<AuditorService>();
    const jwtTokenService = mock<ProviderJwtTokenService>({
      generateJwtToken: vi.fn().mockResolvedValue(Ok("mock-jwt-token"))
    });
    const providerGpuDriverService = mock<ProviderGpuDriverService>();
    const providerInventoryHttpService = mock<ProviderInventoryHttpService>();
    const providerInventoryStatusService = mock<ProviderInventoryStatusService>();
    const featureFlagsService = mock<FeatureFlagsService>();
    featureFlagsService.isEnabled.mockReturnValue(input.isProviderInventoryEnabled ?? false);
    providerAttributesSchemaService.getProviderAttributesSchema.mockResolvedValue(providerAttributeSchemaStub);
    auditorsService.getAuditors.mockResolvedValue([]);

    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const providerVerificationService = mock<ProviderVerificationService>({
      getSummaries: vi.fn().mockResolvedValue(new Map()),
      getViews: vi.fn().mockResolvedValue(new Map())
    });
    const providerVerificationReadiness = mock<ProviderVerificationReadinessService>({ isReady: vi.fn().mockResolvedValue(verificationReady) });
    const coreConfig = mockConfigService<CoreConfigService>({ AEP86_PROVIDER_VERIFICATION_ENABLED: verificationEnabled });

    const service = new ProviderService(
      providerProxyService,
      providerRepository,
      providerAttributesSchemaService,
      auditorsService,
      jwtTokenService,
      providerVerificationService,
      providerVerificationReadiness,
      coreConfig,
      providerGpuDriverService,
      providerInventoryHttpService,
      providerInventoryStatusService,
      new ProviderInventoryDelegationService(featureFlagsService, () => logger),
      createLogger
    );

    return {
      service,
      logger,
      createLogger,
      providerRepository,
      providerAttributesSchemaService,
      auditorsService,
      jwtTokenService,
      providerProxyService,
      providerInventoryStatusService,
      featureFlagsService,
      providerVerificationService,
      providerVerificationReadiness
    };
  }
});

describe(isManifestInvalid.name, () => {
  it("recognises only an http error carrying the invalid manifest code", () => {
    expect(isManifestInvalid(createError(422, "refused", { errorCode: "provider_manifest_invalid" }))).toBe(true);
    expect(isManifestInvalid(createError(422, "refused", { errorCode: "provider_manifest_version_stale" }))).toBe(false);
    expect(isManifestInvalid(Object.assign(new Error("refused"), { errorCode: "provider_manifest_invalid" }))).toBe(false);
  });
});
