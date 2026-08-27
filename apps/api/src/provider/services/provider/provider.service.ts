import { Provider, ProviderSnapshot, ProviderSnapshotNode, ProviderSnapshotNodeCPU, ProviderSnapshotNodeGPU } from "@akashnetwork/database/dbSchemas/akash";
import { AxiosError } from "axios";
import { add } from "date-fns";
import assert from "http-assert";
import createError, { type HttpError, isHttpError } from "http-errors";
import { Op } from "sequelize";
import { inject, singleton } from "tsyringe";

import { Memoize } from "@src/caching/helpers";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { LeaseStatusResponse } from "@src/deployment/http-schemas/lease.schema";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import type { ProviderVerificationListView, ProviderVerificationView } from "@src/provider/provider-verification/provider-verification.schema";
import { ProviderVerificationService } from "@src/provider/provider-verification/provider-verification.service";
import { ProviderVerificationReadinessService } from "@src/provider/provider-verification/provider-verification-readiness.service";
import { ProviderRepository } from "@src/provider/repositories/provider/provider.repository";
import { ProviderAuth, ProviderIdentity, ProviderProxyService } from "@src/provider/services/provider/provider-proxy.service";
import { ProviderGpuDriverService } from "@src/provider/services/provider-gpu-driver/provider-gpu-driver.service";
import { ProviderInventoryDelegationService } from "@src/provider/services/provider-inventory-delegation/provider-inventory-delegation.service";
import { ProviderInventoryHttpService } from "@src/provider/services/provider-inventory-http/provider-inventory-http.service";
import { ProviderInventoryStatusService } from "@src/provider/services/provider-inventory-status/provider-inventory-status.service";
import { ProviderJwtTokenService } from "@src/provider/services/provider-jwt-token/provider-jwt-token.service";
import { ProviderDetail, ProviderList } from "@src/types/provider";
import { toUTC } from "@src/utils";
import { forEachInChunks } from "@src/utils/array/array";
import { getCpuArchAgreement, getReportedCpuArchs } from "@src/utils/cpu-arch/cpu-arch";
import { mapProviderToList } from "@src/utils/map/provider";
import { fromLegacySnapshot, type ProviderStatus } from "@src/utils/map/provider-status";
import { AuditorService } from "../auditors/auditors.service";
import { ProviderAttributesSchemaService } from "../provider-attributes-schema/provider-attributes-schema.service";

const PROVIDER_LIST_ROUTE = "/v1/providers";

const PROVIDER_BATCH_SIZE = 200;

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
type ProviderListWithVerificationSummary = Omit<ProviderList, "verification"> & { verification: ProviderVerificationListView | null };
type WithVerificationView<T extends ProviderList> = Omit<T, "verification"> & { verification: ProviderVerificationView | null };

/** provider-proxy's verdicts on a dial it could not complete or trust, which a manifest sent to the same host would meet too. */
const UNREACHABLE_DIAL_STATUSES = new Set([400, 495, 502, 503, 504]);

const PROVIDER_LEASE_NOT_FOUND_MARK = "no lease for deployment";
/** The provider validates a pushed manifest against the last deployment update it saw on chain, so this refusal is the provider lagging the chain rather than a bad manifest. */
const PROVIDER_MANIFEST_VERSION_STALE_MARK = "manifest version validation failed";
export const PROVIDER_MANIFEST_VERSION_STALE_ERROR_CODE = "provider_manifest_version_stale";
export const PROVIDER_MANIFEST_VERSION_STALE_MESSAGE =
  "Your update was accepted, but the provider has not picked it up yet. Wait a minute and try again. If it keeps failing, change any other value (such as an environment variable) along with your change so the provider receives a fresh update, or contact support.";

function isLeaseNotFoundRefusal(err: unknown): boolean {
  return err instanceof Error && err.message.includes(PROVIDER_LEASE_NOT_FOUND_MARK);
}

/** The provider answers this refusal as a plain-text body, not the JSON the proxy uses for its own errors. */
function isStaleVersionRefusal(err: unknown): boolean {
  if (!(err instanceof AxiosError) || err.response?.status !== 422) return false;

  const body: unknown = err.response.data;

  return typeof body === "string" && body.includes(PROVIDER_MANIFEST_VERSION_STALE_MARK);
}

/** The provider prefixes its refusal of what a manifest itself says with this, so the same manifest is refused again however often it is sent. */
const PROVIDER_MANIFEST_INVALID_MARK = "invalid manifest";
export const PROVIDER_MANIFEST_INVALID_ERROR_CODE = "provider_manifest_invalid";

function invalidManifestReasonOf(err: unknown): string | undefined {
  if (!(err instanceof AxiosError) || err.response?.status !== 422) return undefined;

  const body: unknown = err.response.data;

  return typeof body === "string" && body.startsWith(PROVIDER_MANIFEST_INVALID_MARK) ? body.trim() : undefined;
}

export type InvalidManifestError = HttpError & { data: { reason: string } };

export function isManifestInvalid(error: unknown): error is InvalidManifestError {
  return isHttpError(error) && error.errorCode === PROVIDER_MANIFEST_INVALID_ERROR_CODE;
}

@singleton()
export class ProviderService {
  private readonly MANIFEST_SEND_MAX_RETRIES = 3;
  private readonly MANIFEST_SEND_RETRY_DELAY = 6000;
  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly providerProxy: ProviderProxyService,
    private readonly providerRepository: ProviderRepository,
    private readonly providerAttributesSchemaService: ProviderAttributesSchemaService,
    private readonly auditorsService: AuditorService,
    private readonly jwtTokenService: ProviderJwtTokenService,
    private readonly providerVerificationService: ProviderVerificationService,
    private readonly providerVerificationReadiness: ProviderVerificationReadinessService,
    private readonly coreConfig: CoreConfigService,
    private readonly providerGpuDriverService: ProviderGpuDriverService,
    private readonly providerInventoryHttpService: ProviderInventoryHttpService,
    private readonly providerInventoryStatusService: ProviderInventoryStatusService,
    private readonly providerInventoryDelegationService: ProviderInventoryDelegationService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: ProviderService.name });
  }

  async sendManifest(options: { provider: string; dseq: string; manifest: string; auth: ProviderAuth }) {
    const provider = await this.providerRepository.findActiveByAddress(options.provider);

    assert(provider, 404, `Provider ${options.provider} not found`);

    const manifest = options.manifest.replace(/"quantity":{"val/g, '"size":{"val');
    const providerIdentity: ProviderIdentity = {
      owner: options.provider,
      hostUri: provider.hostUri
    };

    return await this.sendManifestToProvider({ dseq: options.dseq, manifest, auth: options.auth, providerIdentity });
  }

  async toProviderAuth(
    auth: { walletId: number; provider: string },
    scope: Parameters<ProviderJwtTokenService["getGranularLeases"]>[0]["scope"] = ["send-manifest"],
    options: { ttl?: number } = {}
  ): Promise<ProviderAuth> {
    const result = await this.jwtTokenService.generateJwtToken({
      walletId: auth.walletId,
      ttl: options.ttl,
      leases: this.jwtTokenService.getGranularLeases({
        provider: auth.provider,
        scope
      })
    });

    return {
      type: "jwt",
      token: result.unwrap()
    };
  }

  private async sendManifestToProvider(options: { dseq: string; manifest: string; auth: ProviderAuth; providerIdentity: ProviderIdentity }) {
    const push = { provider: options.providerIdentity.owner, hostUri: options.providerIdentity.hostUri, dseq: options.dseq };
    let providerWasBehindTheChain = false;

    for (let attempt = 1; attempt <= this.MANIFEST_SEND_MAX_RETRIES; attempt++) {
      try {
        const result = await this.providerProxy.request(`/deployment/${options.dseq}/manifest`, {
          method: "PUT",
          body: options.manifest,
          auth: options.auth,
          providerIdentity: options.providerIdentity,
          timeout: 15_000
        });

        if (providerWasBehindTheChain) {
          this.logger.info({ event: "PROVIDER_MANIFEST_VERSION_CAUGHT_UP", ...push, attempts: attempt });
          providerWasBehindTheChain = false;
        }

        if (result) return result;
      } catch (err) {
        const isStaleVersion = isStaleVersionRefusal(err);
        providerWasBehindTheChain ||= isStaleVersion;

        if ((isStaleVersion || isLeaseNotFoundRefusal(err)) && attempt < this.MANIFEST_SEND_MAX_RETRIES) {
          await delay(this.MANIFEST_SEND_RETRY_DELAY);
          continue;
        }

        if (isStaleVersion) {
          this.logger.warn({ event: "PROVIDER_MANIFEST_VERSION_STALE", ...push, attempts: attempt });
          throw createError(409, PROVIDER_MANIFEST_VERSION_STALE_MESSAGE, { errorCode: PROVIDER_MANIFEST_VERSION_STALE_ERROR_CODE, originalError: err });
        }

        const invalidManifestReason = invalidManifestReasonOf(err);

        if (invalidManifestReason) {
          this.logger.warn({ event: "PROVIDER_MANIFEST_INVALID", ...push, reason: invalidManifestReason });
          throw createError(
            422,
            `Provider ${push.provider} refused the manifest (${invalidManifestReason}). Sending it again cannot help: correct the SDL and update the deployment.`,
            { errorCode: PROVIDER_MANIFEST_INVALID_ERROR_CODE, data: { reason: invalidManifestReason }, originalError: err }
          );
        }

        if (err instanceof AxiosError && err.response) {
          const message = err.response.data?.message || err.response.data;
          let errorMessage = typeof message === "string" ? message : "Provider request failed";
          let status = err.response.status;

          if (err.response.status === 401) {
            status = 400;
            errorMessage = `Invalid provider ${options.auth.type} credentials`;
          }

          if (err.response.status === 500) {
            status = 503;
            errorMessage = "Provider service is temporarily unavailable";
          }

          throw createError(status, errorMessage, {
            originalError: err
          });
        }

        throw err;
      }
    }
  }

  async getLeaseStatus(providerAddress: string, dseq: string, gseq: number, oseq: number, auth: ProviderAuth): Promise<LeaseStatusResponse> {
    const provider = await this.providerRepository.findActiveByAddress(providerAddress);
    assert(provider, 404, `Provider ${providerAddress} not found`);

    const providerIdentity: ProviderIdentity = {
      owner: providerAddress,
      hostUri: provider.hostUri
    };

    return await this.providerProxy.request<LeaseStatusResponse>(`/lease/${dseq}/${gseq}/${oseq}/status`, {
      method: "GET",
      auth,
      providerIdentity,
      timeout: 15000
    });
  }

  /** Dials the same host, port and TLS a manifest send uses, so a provider refused here would also have refused its manifest. */
  async assertReachable(providerAddress: string): Promise<void> {
    const provider = await this.providerRepository.findActiveByAddress(providerAddress);
    assert(provider, 404, `Provider ${providerAddress} not found`);

    try {
      await this.providerProxy.request("/version", {
        method: "GET",
        providerIdentity: { owner: providerAddress, hostUri: provider.hostUri },
        timeout: 5_000
      });
    } catch (error) {
      if (!(error instanceof AxiosError) || !error.response) throw error;

      if (UNREACHABLE_DIAL_STATUSES.has(error.response.status)) {
        throw createError(502, `Provider ${provider.hostUri} could not be reached, so no lease was created. Choose another bid or try again later.`, {
          errorCode: "provider_unreachable"
        });
      }
    }
  }

  async getProviderList(trial = false, route = PROVIDER_LIST_ROUTE): Promise<ProviderListWithVerificationSummary[]> {
    const providers = await this.providerInventoryDelegationService.read({
      flag: FeatureFlags.PROVIDER_INVENTORY_PROVIDERS,
      route,
      fromProviderInventory: () => this.getProviderListFromInventory(trial),
      fromLegacy: () => this.getLegacyProviderList(trial)
    });
    return this.attachVerificationSummaries(providers);
  }

  @Memoize({ ttlInSeconds: 60 })
  private async getProviderListFromInventory(trial: boolean): Promise<ProviderList[]> {
    const [providers, statusOf] = await Promise.all([
      this.#findEveryProviderWithAttributesAndAuditors(trial),
      this.providerInventoryStatusService.findStatuses()
    ]);

    return await this.#toProviderListPerHost(
      providers,
      provider => statusOf(provider.owner).isOnline,
      provider => statusOf(provider.owner)
    );
  }

  @Memoize({ ttlInSeconds: 60 })
  private async getLegacyProviderList(trial: boolean): Promise<ProviderList[]> {
    const providersWithAttributesAndAuditors = await this.#findEveryProviderWithAttributesAndAuditors(trial);
    const providerWithNodes = await this.#findInBatches(({ limit, offset }) => this.providerRepository.getProviderWithNodes({ limit, offset }));

    const providerByOwner = new Map<string, Provider>();
    await forEachInChunks(providerWithNodes, provider => {
      providerByOwner.set(provider.owner, provider);
    });

    return await this.#toProviderListPerHost(
      providersWithAttributesAndAuditors,
      provider => provider.isOnline,
      provider => fromLegacySnapshot(provider, providerByOwner.get(provider.owner)?.lastSuccessfulSnapshot)
    );
  }

  async #findEveryProviderWithAttributesAndAuditors(trial: boolean): Promise<Provider[]> {
    return await this.#findInBatches(({ limit, offset }) => this.providerRepository.getWithAttributesAndAuditors({ trial, limit, offset }));
  }

  /** Batches keep Sequelize hydration from blocking the event loop. */
  async #findInBatches(findBatch: (page: { limit: number; offset: number }) => Promise<Provider[]>): Promise<Provider[]> {
    const providers: Provider[] = [];
    let offset = 0;
    let batch: Provider[];
    do {
      batch = await findBatch({ limit: PROVIDER_BATCH_SIZE, offset });
      providers.push(...batch);
      offset += PROVIDER_BATCH_SIZE;
    } while (batch.length === PROVIDER_BATCH_SIZE);

    return providers;
  }

  async #toProviderListPerHost(
    providers: Provider[],
    isOnlineOf: (provider: Provider) => boolean | undefined,
    statusOf: (provider: Provider) => ProviderStatus
  ): Promise<ProviderList[]> {
    const providerByHostUri = new Map<string, Provider>();
    await forEachInChunks(providers, provider => {
      const existing = providerByHostUri.get(provider.hostUri);
      if (
        !existing ||
        (!isOnlineOf(existing) && isOnlineOf(provider)) ||
        (isOnlineOf(existing) === isOnlineOf(provider) && provider.createdHeight > existing.createdHeight)
      ) {
        providerByHostUri.set(provider.hostUri, provider);
      }
    });
    const distinctProviders = Array.from(providerByHostUri.values());

    const [auditors, providerAttributeSchema] = await Promise.all([
      this.auditorsService.getAuditors(),
      this.providerAttributesSchemaService.getProviderAttributesSchema()
    ]);

    const finalProviders: ProviderList[] = [];
    await forEachInChunks(distinctProviders, provider => {
      finalProviders.push(mapProviderToList(provider, providerAttributeSchema, auditors, statusOf(provider)));
    });

    return finalProviders;
  }

  async getProviderListByAddresses(addresses: string[], trial = false, route = PROVIDER_LIST_ROUTE): Promise<ProviderListWithVerificationSummary[]> {
    const providers = await this.providerInventoryDelegationService.read({
      flag: FeatureFlags.PROVIDER_INVENTORY_PROVIDERS,
      route,
      fromProviderInventory: () => this.#getProviderListByAddressesFromInventory(addresses, trial),
      fromLegacy: () => this.#getLegacyProviderListByAddresses(addresses, trial)
    });
    return this.attachVerificationSummaries(providers);
  }

  async #getProviderListByAddressesFromInventory(addresses: string[], trial: boolean): Promise<ProviderList[]> {
    const [providersWithAttributesAndAuditors, statusOf, auditors, providerAttributeSchema] = await Promise.all([
      this.providerRepository.getWithAttributesAndAuditors({ trial, addresses }),
      this.providerInventoryStatusService.findStatuses(addresses),
      this.auditorsService.getAuditors(),
      this.providerAttributesSchemaService.getProviderAttributesSchema()
    ]);

    return distinctByOwner(providersWithAttributesAndAuditors).map(provider =>
      mapProviderToList(provider, providerAttributeSchema, auditors, statusOf(provider.owner))
    );
  }

  async #getLegacyProviderListByAddresses(addresses: string[], trial: boolean): Promise<ProviderList[]> {
    const [providersWithAttributesAndAuditors, providerWithNodes, auditors, providerAttributeSchema] = await Promise.all([
      this.providerRepository.getWithAttributesAndAuditors({ trial, addresses }),
      this.providerRepository.getProviderWithNodes({ addresses }),
      this.auditorsService.getAuditors(),
      this.providerAttributesSchemaService.getProviderAttributesSchema()
    ]);

    const snapshotByOwner = new Map(providerWithNodes.map(provider => [provider.owner, provider.lastSuccessfulSnapshot]));

    return distinctByOwner(providersWithAttributesAndAuditors).map(provider =>
      mapProviderToList(provider, providerAttributeSchema, auditors, fromLegacySnapshot(provider, snapshotByOwner.get(provider.owner)))
    );
  }

  async getProvider(address: string) {
    const provider = await this.providerInventoryDelegationService.read({
      flag: FeatureFlags.PROVIDER_INVENTORY_PROVIDERS,
      route: "/v1/providers/{address}",
      fromProviderInventory: () => this.getProviderFromInventory(address),
      fromLegacy: () => this.getLegacyProvider(address)
    });

    if (!provider) return null;

    const [withVerification] = await this.attachVerificationView([provider]);
    return withVerification;
  }

  @Memoize({ ttlInSeconds: 30, maxEntries: 500 })
  private async getProviderFromInventory(address: string): Promise<ProviderDetail | null> {
    const provider = await this.providerRepository.getProviderByAddressWithAttributes(address);

    if (!provider) return null;

    const { status, uptime } = await this.providerInventoryStatusService.findStatusDetail(provider.owner);

    return await this.#toProviderDetail(provider, status, uptime);
  }

  @Memoize({ ttlInSeconds: 30, maxEntries: 500 })
  private async getLegacyProvider(address: string): Promise<ProviderDetail | null> {
    const nowUtc = toUTC(new Date());
    const provider = await this.providerRepository.getProviderByAddressWithAttributes(address);

    if (!provider) return null;

    const uptimeSnapshots = await ProviderSnapshot.findAll({
      attributes: ["isOnline", "id", "checkDate"],
      where: {
        owner: provider.owner,
        checkDate: {
          [Op.gte]: add(nowUtc, { days: -1 })
        }
      }
    });

    const lastSuccessfulSnapshot = provider.lastSuccessfulSnapshotId
      ? await ProviderSnapshot.findOne({
          where: {
            id: provider.lastSuccessfulSnapshotId
          },
          order: [["checkDate", "DESC"]],
          include: [
            {
              model: ProviderSnapshotNode,
              include: [
                { model: ProviderSnapshotNodeGPU },
                { model: ProviderSnapshotNodeCPU, attributes: ["id", "snapshotNodeId", "arch", "vendor", "model", "vcores"] }
              ]
            }
          ]
        })
      : null;

    return await this.#toProviderDetail(
      provider,
      fromLegacySnapshot(provider, lastSuccessfulSnapshot),
      uptimeSnapshots.map(ps => ({
        id: ps.id,
        isOnline: ps.isOnline,
        checkDate: ps.checkDate
      }))
    );
  }

  async #toProviderDetail(provider: Provider, status: ProviderStatus, uptime: ProviderDetail["uptime"]): Promise<ProviderDetail> {
    const [auditors, providerAttributeSchema, gpuDrivers, reclamationWindow] = await Promise.all([
      this.auditorsService.getAuditors(),
      this.providerAttributesSchemaService.getProviderAttributesSchema(),
      this.providerGpuDriverService.findRecentDrivers(provider.owner),
      this.#findReclamationWindowIfReadable(provider.owner)
    ]);

    const providerList = mapProviderToList(provider, providerAttributeSchema, auditors, status);
    const reportedCpuArchs = getReportedCpuArchs(status.nodes);

    const mappedProvider = {
      ...providerList,
      reportedCpuArchs,
      cpuArchAgreement: getCpuArchAgreement(providerList.hardwareCpuArch, reportedCpuArchs),
      gpuDrivers,
      ...(reclamationWindow !== undefined && { reclamationWindow }),
      uptime
    };

    return mappedProvider;
  }

  private async attachVerificationSummaries(providers: ProviderList[]): Promise<ProviderListWithVerificationSummary[]> {
    if (!this.coreConfig.get("AEP86_PROVIDER_VERIFICATION_ENABLED") || !(await this.providerVerificationReadiness.isReady())) {
      return providers.map(provider => ({ ...provider, verification: null }));
    }

    const verificationByProvider = await this.providerVerificationService.getSummaries(providers.map(provider => provider.owner));

    return providers.map(provider => ({ ...provider, verification: verificationByProvider.get(provider.owner) ?? null }));
  }

  private async attachVerificationView<T extends ProviderList>(providers: T[]): Promise<WithVerificationView<T>[]> {
    if (!this.coreConfig.get("AEP86_PROVIDER_VERIFICATION_ENABLED") || !(await this.providerVerificationReadiness.isReady())) {
      return providers.map(provider => ({ ...provider, verification: null }));
    }

    const verificationByProvider = await this.providerVerificationService.getViews(
      providers.map(provider => ({ provider: provider.owner, providerDeclaredTier: provider.tier }))
    );

    return providers.map(provider => ({ ...provider, verification: verificationByProvider.get(provider.owner) ?? null }));
  }

  async #findReclamationWindowIfReadable(owner: string): Promise<number | null | undefined> {
    try {
      return await this.providerInventoryHttpService.findReclamationWindow(owner);
    } catch (error) {
      this.logger.warn({ event: "PROVIDER_RECLAMATION_WINDOW_UNREADABLE", provider: owner, error });
      return undefined;
    }
  }
}

function distinctByOwner(providers: Provider[]): Provider[] {
  const seenOwners = new Set<string>();

  return providers.filter(provider => {
    if (seenOwners.has(provider.owner)) return false;

    seenOwners.add(provider.owner);
    return true;
  });
}
