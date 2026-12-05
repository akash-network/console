import type { ChainNodeWebSDK } from "@akashnetwork/chain-sdk/web";
import { mock, mockDeep } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";

import type { LoggerFactory } from "@src/providers/logger-factory.provider";
import type { ChainProvider } from "@src/types/chain-provider";
import { ChainProviderPollerService } from "./chain-provider-poller.service";

type ProvidersResponse = Awaited<ReturnType<ChainNodeWebSDK["akash"]["provider"]["v1beta4"]["getProviders"]>>;
type AuditResponse = Awaited<ReturnType<ChainNodeWebSDK["akash"]["audit"]["v1"]["getAllProvidersAttributes"]>>;
type ChainSDKProvider = ProvidersResponse["providers"][number];
type AuditRecord = AuditResponse["providers"][number];

describe(ChainProviderPollerService.name, () => {
  it("terminates pagination when the SDK returns an empty Uint8Array as nextKey", async () => {
    const { service, getProviders } = setup();
    getProviders.mockResolvedValueOnce(providersResponse([chainProvider({ owner: "akash1aaa" })], new Uint8Array(0)));

    const batches: ChainProvider[][] = [];
    for await (const batch of service.poll()) {
      batches.push(batch);
    }

    expect(batches).toHaveLength(1);
    expect(getProviders).toHaveBeenCalledTimes(1);
  });

  it("terminates pagination when nextKey is undefined", async () => {
    const { service, getProviders } = setup();
    getProviders.mockResolvedValueOnce(
      mock<ProvidersResponse>({
        providers: [chainProvider({ owner: "akash1aaa" })],
        pagination: undefined
      })
    );

    const batches: ChainProvider[][] = [];
    for await (const batch of service.poll()) {
      batches.push(batch);
    }

    expect(batches).toHaveLength(1);
    expect(getProviders).toHaveBeenCalledTimes(1);
  });

  it("follows nextKey across multiple pages and stops when the terminator is returned", async () => {
    const { service, getProviders } = setup();
    const pageOneKey = new Uint8Array([1, 2, 3]);
    getProviders
      .mockResolvedValueOnce(providersResponse([chainProvider({ owner: "akash1aaa" })], pageOneKey))
      .mockResolvedValueOnce(providersResponse([chainProvider({ owner: "akash1bbb" })], new Uint8Array(0)));

    const batches: ChainProvider[][] = [];
    for await (const batch of service.poll()) {
      batches.push(batch);
    }

    expect(batches).toHaveLength(2);
    expect(getProviders).toHaveBeenCalledTimes(2);
    expect(getProviders).toHaveBeenNthCalledWith(2, expect.objectContaining({ pagination: expect.objectContaining({ key: pageOneKey }) }), expect.anything());
  });

  it("merges signed audit attributes into providers by owner", async () => {
    const { service, getAllProvidersAttributes, getProviders } = setup();
    getAllProvidersAttributes.mockResolvedValueOnce(
      auditResponse(
        [
          mock<AuditRecord>({
            owner: "akash1aaa",
            auditor: "akash1auditor",
            attributes: [{ key: "region", value: "us-west" }]
          })
        ],
        new Uint8Array(0)
      )
    );
    getProviders.mockResolvedValueOnce(providersResponse([chainProvider({ owner: "akash1aaa" }), chainProvider({ owner: "akash1bbb" })], new Uint8Array(0)));

    const [batch] = await Array.fromAsync(service.poll());

    expect(batch[0].signedAttributes).toEqual([{ key: "region", value: "us-west", auditor: "akash1auditor" }]);
    expect(batch[1].signedAttributes).toEqual([]);
  });

  it("follows nextKey across multiple audit pages and merges attributes from every page", async () => {
    const { service, getAllProvidersAttributes, getProviders } = setup();
    const pageOneKey = new Uint8Array([1, 2, 3]);
    getAllProvidersAttributes
      .mockResolvedValueOnce(
        auditResponse([mock<AuditRecord>({ owner: "akash1aaa", auditor: "akash1auditor1", attributes: [{ key: "region", value: "us-west" }] })], pageOneKey)
      )
      .mockResolvedValueOnce(
        auditResponse([mock<AuditRecord>({ owner: "akash1aaa", auditor: "akash1auditor2", attributes: [{ key: "tier", value: "gpu" }] })], new Uint8Array(0))
      );
    getProviders.mockResolvedValueOnce(providersResponse([chainProvider({ owner: "akash1aaa" })], new Uint8Array(0)));

    const [batch] = await Array.fromAsync(service.poll());

    expect(getAllProvidersAttributes).toHaveBeenCalledTimes(2);
    expect(getAllProvidersAttributes).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ pagination: expect.objectContaining({ key: pageOneKey }) }),
      expect.anything()
    );
    expect(batch[0].signedAttributes).toEqual([
      { key: "region", value: "us-west", auditor: "akash1auditor1" },
      { key: "tier", value: "gpu", auditor: "akash1auditor2" }
    ]);
  });

  describe("when an attribute holds characters the database refuses", () => {
    it("removes NUL characters and lone surrogates from self and signed attributes", async () => {
      const { service, getAllProvidersAttributes, getProviders } = setup();
      getAllProvidersAttributes.mockResolvedValueOnce(
        auditResponse(
          [mock<AuditRecord>({ owner: "akash1aaa", auditor: "akash1auditor", attributes: [{ key: "tier\0", value: "gpu\uD800" }] })],
          new Uint8Array(0)
        )
      );
      getProviders.mockResolvedValueOnce(
        providersResponse([chainProvider({ owner: "akash1aaa", attributes: [{ key: "region", value: "us-west\0" }] })], new Uint8Array(0))
      );

      const [batch] = await Array.fromAsync(service.poll());

      expect(batch[0].selfAttributes).toEqual([{ key: "region", value: "us-west" }]);
      expect(batch[0].signedAttributes).toEqual([{ key: "tier", value: "gpu", auditor: "akash1auditor" }]);
    });

    it("keeps the other providers of the page", async () => {
      const { service, getProviders } = setup();
      getProviders.mockResolvedValueOnce(
        providersResponse(
          [chainProvider({ owner: "akash1aaa", attributes: [{ key: "region", value: "us-west\0" }] }), chainProvider({ owner: "akash1bbb" })],
          new Uint8Array(0)
        )
      );

      const [batch] = await Array.fromAsync(service.poll());

      expect(batch.map(provider => provider.owner)).toEqual(["akash1aaa", "akash1bbb"]);
    });

    it("logs the owner, the auditor of a signed attribute, and the key of each attribute it cleans", async () => {
      const { service, getAllProvidersAttributes, getProviders, logger } = setup();
      getAllProvidersAttributes.mockResolvedValueOnce(
        auditResponse([mock<AuditRecord>({ owner: "akash1bbb", auditor: "akash1auditor", attributes: [{ key: "tier", value: "gpu\0" }] })], new Uint8Array(0))
      );
      getProviders.mockResolvedValueOnce(
        providersResponse([chainProvider({ owner: "akash1aaa", attributes: [{ key: "region\0", value: "us-west" }] })], new Uint8Array(0))
      );

      await Array.fromAsync(service.poll());

      expect(logger.warn).toHaveBeenCalledWith({ event: "PROVIDER_ATTRIBUTE_CLEANED", owner: "akash1bbb", auditor: "akash1auditor", key: "tier" });
      expect(logger.warn).toHaveBeenCalledWith({ event: "PROVIDER_ATTRIBUTE_CLEANED", owner: "akash1aaa", key: "region" });
    });

    it("logs nothing for well-formed attributes", async () => {
      const { service, getProviders, logger } = setup();
      getProviders.mockResolvedValueOnce(
        providersResponse([chainProvider({ owner: "akash1aaa", attributes: [{ key: "region", value: "us-west 🚀" }] })], new Uint8Array(0))
      );

      const [batch] = await Array.fromAsync(service.poll());

      expect(batch[0].selfAttributes).toEqual([{ key: "region", value: "us-west 🚀" }]);
      expect(logger.warn).not.toHaveBeenCalled();
    });
  });

  function setup() {
    const chainSDK = mockDeep<ChainNodeWebSDK>();
    const getAllProvidersAttributes = chainSDK.akash.audit.v1.getAllProvidersAttributes;
    const getProviders = chainSDK.akash.provider.v1beta4.getProviders;

    getAllProvidersAttributes.mockResolvedValue(auditResponse([], new Uint8Array(0)));

    const logger = mock<ReturnType<LoggerFactory>>();
    const loggerFactory: LoggerFactory = () => logger;
    const service = new ChainProviderPollerService(chainSDK, loggerFactory);

    return { service, chainSDK, getAllProvidersAttributes, getProviders, logger };
  }
});

function chainProvider(overrides: Partial<ChainSDKProvider>): ChainSDKProvider {
  return mock<ChainSDKProvider>({
    owner: "akash1default",
    hostUri: "https://provider.example.com:8443",
    attributes: [],
    ...overrides
  });
}

function providersResponse(providers: ChainSDKProvider[], nextKey: Uint8Array): ProvidersResponse {
  return { providers, pagination: { nextKey } } as unknown as ProvidersResponse;
}

function auditResponse(providers: AuditRecord[], nextKey: Uint8Array): AuditResponse {
  return { providers, pagination: { nextKey } } as unknown as AuditResponse;
}
