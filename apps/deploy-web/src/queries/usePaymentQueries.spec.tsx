import { mock } from "@akashnetwork/dev-config/test/mock";
import type { StripeService } from "@akashnetwork/http-sdk";
import { ApiError } from "@akashnetwork/openapi-sdk";
import { createProxy } from "@akashnetwork/react-query-proxy";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "bun:test";

import { SKIP_REPORTING_REFUSED_INPUT } from "@src/services/query-error-policy/query-error-policy";
import { QueryKeys } from "./queryKeys";
import {
  useDefaultPaymentMethodQuery,
  useFirstPurchaseBonusQuery,
  usePaymentMethodsQuery,
  usePaymentMutations,
  usePaymentTransactionsQuery,
  useRecentPaymentRefusalsQuery,
  useSetupIntentMutation
} from "./usePaymentQueries";

import { act } from "@testing-library/react";
import {
  createMockCouponResponse,
  createMockItems,
  createMockPaymentMethod,
  createMockPaymentResponse,
  createMockRemovedPaymentMethod,
  createMockSetupIntent,
  createMockTransaction
} from "@tests/seeders/payment";
import { type RenderAppHookOptions, setupQuery } from "@tests/unit/query-client";

type ApiService = ReturnType<NonNullable<NonNullable<RenderAppHookOptions["services"]>["api"]>>;

function setupQueryWithClient<T>(hook: () => T, options?: RenderAppHookOptions) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false
      }
    }
  });

  const hookResult = setupQuery(hook, {
    ...options,
    services: {
      ...options?.services,
      queryClient: () => queryClient
    }
  });

  return { ...hookResult, queryClient };
}

describe("usePaymentQueries", () => {
  it("fetches payment methods", async () => {
    const mockMethods = createMockItems(createMockPaymentMethod, 2);
    const stripeService = mock<StripeService>({
      getPaymentMethods: vi.fn().mockResolvedValue(mockMethods)
    });
    const { result } = setupQuery(() => usePaymentMethodsQuery(), {
      services: { stripe: () => stripeService }
    });
    await vi.waitFor(() => {
      expect(stripeService.getPaymentMethods).toHaveBeenCalled();
      expect(result.current.isSuccess).toBe(true);
      expect(result.current.data).toEqual(mockMethods);
    });
  });

  it("fetches default payment method", async () => {
    const mockDefaultMethod = createMockPaymentMethod({ isDefault: true });
    const getDefaultPaymentMethod = vi.fn().mockResolvedValue({ data: mockDefaultMethod });
    const api = createProxy({ v1: { getDefaultPaymentMethod } }) as unknown as ApiService;
    const { result } = setupQuery(() => useDefaultPaymentMethodQuery(), {
      services: { api: () => api }
    });
    await vi.waitFor(() => {
      expect(getDefaultPaymentMethod).toHaveBeenCalled();
      expect(result.current.isSuccess).toBe(true);
      expect(result.current.data).toEqual(mockDefaultMethod);
    });
  });

  it("returns null when default payment method is not found", async () => {
    const getDefaultPaymentMethod = vi.fn().mockRejectedValue(new ApiError(404, undefined, "GET /v1/stripe/payment-methods/default → 404"));
    const api = createProxy({ v1: { getDefaultPaymentMethod } }) as unknown as ApiService;
    const { result } = setupQuery(() => useDefaultPaymentMethodQuery(), {
      services: { api: () => api }
    });
    await vi.waitFor(() => {
      expect(getDefaultPaymentMethod).toHaveBeenCalled();
      expect(result.current.isSuccess).toBe(true);
      expect(result.current.data).toBeNull();
    });
  });

  it("rethrows non-404 errors from default payment method", async () => {
    const getDefaultPaymentMethod = vi.fn().mockRejectedValue(new ApiError(500, undefined, "GET /v1/stripe/payment-methods/default → 500"));
    const api = createProxy({ v1: { getDefaultPaymentMethod } }) as unknown as ApiService;
    const { result } = setupQuery(() => useDefaultPaymentMethodQuery(), {
      services: { api: () => api }
    });
    await vi.waitFor(() => {
      expect(getDefaultPaymentMethod).toHaveBeenCalled();
      expect(result.current.isError).toBe(true);
    });
  });

  it("fetches payment transactions", async () => {
    const transactions = createMockItems(createMockTransaction, 2);
    const listStripeTransactions = vi.fn().mockResolvedValue({ data: { transactions, totalCount: 2, hasMore: false } });
    const api = createProxy({ v1: { listStripeTransactions } }) as unknown as ApiService;
    const { result } = setupQuery(() => usePaymentTransactionsQuery({ limit: 2 }), {
      services: { api: () => api }
    });
    await vi.waitFor(() => {
      expect(listStripeTransactions).toHaveBeenCalledWith(expect.objectContaining({ limit: 2 }));
      expect(result.current.isSuccess).toBe(true);
      expect(result.current.data?.transactions).toEqual(transactions);
    });
  });

  it("fetches whether the first-purchase bonus applies", async () => {
    const getFirstPurchaseBonus = vi.fn().mockResolvedValue({ data: { eligible: true } });
    const api = createProxy({ v1: { getFirstPurchaseBonus } }) as unknown as ApiService;
    const { result } = setupQuery(() => useFirstPurchaseBonusQuery(), {
      services: { api: () => api }
    });

    await vi.waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    expect(result.current.data).toEqual({ eligible: true });
  });

  it("fetches the payer's recent payment refusals", async () => {
    const refusals = { refusedPaymentMethodIds: ["pm_refused"], pausedUntil: null };
    const listPaymentMethodRefusals = vi.fn().mockResolvedValue({ data: refusals });
    const api = createProxy({ v1: { listPaymentMethodRefusals } }) as unknown as ApiService;
    const { result } = setupQuery(() => useRecentPaymentRefusalsQuery(), {
      services: { api: () => api }
    });

    await vi.waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    expect(result.current.data).toEqual(refusals);
  });

  it("does not report the api refusing to say whether the first-purchase bonus applies", async () => {
    const getFirstPurchaseBonus = vi.fn().mockRejectedValue(new ApiError(403, undefined, "GET /v1/stripe/first-purchase-bonus → 403"));
    const api = createProxy({ v1: { getFirstPurchaseBonus } }) as unknown as ApiService;
    const { result, queryClient } = setupQueryWithClient(() => useFirstPurchaseBonusQuery(), {
      services: { api: () => api }
    });

    await vi.waitFor(() => {
      expect(result.current.isError).toBe(true);
    });
    const [query] = queryClient.getQueryCache().getAll();
    expect(query.meta).toEqual(SKIP_REPORTING_REFUSED_INPUT);
  });

  it("creates a setup intent that keeps every payment method Billing offers", async () => {
    const mockSetupIntent = createMockSetupIntent();
    const stripeService = mock<StripeService>({
      createSetupIntent: vi.fn().mockResolvedValue(mockSetupIntent)
    });
    const { result } = setupQuery(() => useSetupIntentMutation(), {
      services: { stripe: () => stripeService }
    });
    await act(async () => result.current.mutateAsync());
    await vi.waitFor(() => {
      expect(stripeService.createSetupIntent).toHaveBeenCalledExactlyOnceWith();
    });
  });

  describe("usePaymentMutations", () => {
    it("refreshes transactions, payment methods, and the default method after a settled payment", async () => {
      const mockPaymentResponse = createMockPaymentResponse({ requiresAction: false });
      const stripeService = mock<StripeService>({
        confirmPayment: vi.fn().mockResolvedValue(mockPaymentResponse),
        getPaymentMethods: vi.fn().mockResolvedValue([])
      });
      const api = createProxy({
        v1: { listStripeTransactions: vi.fn(), getDefaultPaymentMethod: vi.fn(), getWalletSettings: vi.fn(), listOrganizations: vi.fn() }
      }) as unknown as ApiService;
      const { result, queryClient } = setupQueryWithClient(() => usePaymentMutations(), {
        services: { stripe: () => stripeService, api: () => api }
      });

      const invalidateQueriesSpy = vi.spyOn(queryClient, "invalidateQueries");

      await act(async () => {
        await result.current.confirmPayment.mutateAsync({
          userId: "u1",
          paymentMethodId: mockPaymentResponse.id,
          amount: mockPaymentResponse.amount
        });
      });

      await vi.waitFor(() => {
        expect(stripeService.confirmPayment).toHaveBeenCalled();
        expect(invalidateQueriesSpy).toHaveBeenCalledWith({ queryKey: api.v1.listStripeTransactions.getKey() });
        expect(stripeService.getPaymentMethods).toHaveBeenCalled();
        expect(invalidateQueriesSpy).toHaveBeenCalledWith({ queryKey: api.v1.getDefaultPaymentMethod.getKey() });
      });
    });

    it("skips payment-method invalidation while a payment still requires 3DS action", async () => {
      const mockPaymentResponse = createMockPaymentResponse({ requiresAction: true });
      const stripeService = mock<StripeService>({
        confirmPayment: vi.fn().mockResolvedValue(mockPaymentResponse)
      });
      const api = createProxy({ v1: { listStripeTransactions: vi.fn() } }) as unknown as ApiService;
      const { result, queryClient } = setupQueryWithClient(() => usePaymentMutations(), {
        services: { stripe: () => stripeService, api: () => api }
      });

      const invalidateQueriesSpy = vi.spyOn(queryClient, "invalidateQueries");

      await act(async () => {
        await result.current.confirmPayment.mutateAsync({
          userId: "u1",
          paymentMethodId: mockPaymentResponse.id,
          amount: mockPaymentResponse.amount
        });
      });

      await vi.waitFor(() => {
        expect(stripeService.confirmPayment).toHaveBeenCalled();
        expect(invalidateQueriesSpy).toHaveBeenCalledWith({ queryKey: api.v1.listStripeTransactions.getKey() });
      });
      expect(stripeService.getPaymentMethods).not.toHaveBeenCalled();
    });

    it("applies coupon and invalidate discounts", async () => {
      const mockCouponResponse = createMockCouponResponse();
      const stripeService = mock<StripeService>({
        applyCoupon: vi.fn().mockResolvedValue(mockCouponResponse)
      });
      const { result } = setupQuery(() => usePaymentMutations(), {
        services: { stripe: () => stripeService }
      });

      await act(async () => {
        await result.current.applyCoupon.mutateAsync({ coupon: "WELCOME10", userId: "u1" });
      });

      await vi.waitFor(() => {
        expect(stripeService.applyCoupon).toHaveBeenCalledWith("WELCOME10", "u1");
      });
    });

    it("handles coupon application error response", async () => {
      const mockErrorResponse = {
        error: {
          message: "No valid promotion code or coupon found with the provided code"
        }
      };
      const stripeService = mock<StripeService>({
        applyCoupon: vi.fn().mockResolvedValue(mockErrorResponse)
      });
      const { result } = setupQuery(() => usePaymentMutations(), {
        services: { stripe: () => stripeService }
      });

      const response = await act(async () => result.current.applyCoupon.mutateAsync({ coupon: "INVALID", userId: "u1" }));
      expect(response.error?.message).toBe("No valid promotion code or coupon found with the provided code");

      await vi.waitFor(() => {
        expect(stripeService.applyCoupon).toHaveBeenCalledWith("INVALID", "u1");
      });
    });

    it("removes payment method and refreshes the methods, default, wallet settings and organizations queries", async () => {
      const mockRemovedPaymentMethod = createMockRemovedPaymentMethod();
      const stripeService = mock<StripeService>({
        removePaymentMethod: vi.fn().mockResolvedValue(mockRemovedPaymentMethod),
        getPaymentMethods: vi.fn().mockResolvedValue([])
      });
      const api = createProxy({
        v1: { getDefaultPaymentMethod: vi.fn(), getWalletSettings: vi.fn(), listOrganizations: vi.fn() }
      }) as unknown as ApiService;
      const { result, queryClient } = setupQueryWithClient(() => usePaymentMutations(), {
        services: { stripe: () => stripeService, api: () => api }
      });

      const invalidateQueriesSpy = vi.spyOn(queryClient, "invalidateQueries");

      await act(async () => {
        await result.current.removePaymentMethod.mutateAsync(mockRemovedPaymentMethod.id);
      });

      await vi.waitFor(() => {
        expect(stripeService.removePaymentMethod).toHaveBeenCalledWith(mockRemovedPaymentMethod.id);
        expect(stripeService.getPaymentMethods).toHaveBeenCalled();
        expect(invalidateQueriesSpy).toHaveBeenCalledWith({ queryKey: api.v1.getDefaultPaymentMethod.getKey() });
        expect(invalidateQueriesSpy).toHaveBeenCalledWith({ queryKey: api.v1.getWalletSettings.getKey() });
        expect(invalidateQueriesSpy).toHaveBeenCalledWith({ queryKey: api.v1.listOrganizations.getKey() });
      });
    });

    it("validates payment method after 3DS and refreshes the methods and default queries", async () => {
      const mockValidationResponse = { success: true };
      const stripeService = mock<StripeService>({
        validatePaymentMethodAfter3DS: vi.fn().mockResolvedValue(mockValidationResponse),
        getPaymentMethods: vi.fn().mockResolvedValue([])
      });
      const api = createProxy({
        v1: { getDefaultPaymentMethod: vi.fn(), getWalletSettings: vi.fn(), listOrganizations: vi.fn() }
      }) as unknown as ApiService;
      const { result, queryClient } = setupQueryWithClient(() => usePaymentMutations(), {
        services: { stripe: () => stripeService, api: () => api }
      });

      const invalidateQueriesSpy = vi.spyOn(queryClient, "invalidateQueries");

      await act(async () => {
        await result.current.validatePaymentMethodAfter3DS.mutateAsync({
          paymentMethodId: "pm_123",
          paymentIntentId: "pi_123"
        });
      });

      await vi.waitFor(() => {
        expect(stripeService.validatePaymentMethodAfter3DS).toHaveBeenCalledWith({
          paymentMethodId: "pm_123",
          paymentIntentId: "pi_123"
        });
        expect(stripeService.getPaymentMethods).toHaveBeenCalled();
        expect(invalidateQueriesSpy).toHaveBeenCalledWith({ queryKey: api.v1.getDefaultPaymentMethod.getKey() });
      });
    });

    it("refreshes the wallet settings so an auto top-up pause lifted by the new card stops showing", async () => {
      const stripeService = mock<StripeService>({
        setPaymentMethodAsDefault: vi.fn().mockResolvedValue(createMockPaymentMethod({ isDefault: true })),
        getPaymentMethods: vi.fn().mockResolvedValue([])
      });
      const api = createProxy({
        v1: { getDefaultPaymentMethod: vi.fn(), getWalletSettings: vi.fn(), listOrganizations: vi.fn() }
      }) as unknown as ApiService;
      const { result, queryClient } = setupQueryWithClient(() => usePaymentMutations(), {
        services: { stripe: () => stripeService, api: () => api }
      });

      const invalidateQueriesSpy = vi.spyOn(queryClient, "invalidateQueries");

      await act(async () => {
        await result.current.setPaymentMethodAsDefault.mutateAsync("pm_123");
      });

      await vi.waitFor(() => {
        expect(invalidateQueriesSpy).toHaveBeenCalledWith({ queryKey: api.v1.getWalletSettings.getKey() });
      });
    });

    it("waits for the methods list to load before invalidating the default and organizations queries", async () => {
      let resolvePaymentMethods!: (methods: never[]) => void;
      const stripeService = mock<StripeService>({
        setPaymentMethodAsDefault: vi.fn().mockResolvedValue(createMockPaymentMethod({ isDefault: true })),
        getPaymentMethods: vi.fn().mockReturnValue(
          new Promise(resolve => {
            resolvePaymentMethods = resolve;
          })
        )
      });
      const api = createProxy({
        v1: { getDefaultPaymentMethod: vi.fn(), getWalletSettings: vi.fn(), listOrganizations: vi.fn() }
      }) as unknown as ApiService;
      const { result, queryClient } = setupQueryWithClient(() => usePaymentMutations(), {
        services: { stripe: () => stripeService, api: () => api }
      });
      const invalidateQueriesSpy = vi.spyOn(queryClient, "invalidateQueries");

      await act(async () => {
        await result.current.setPaymentMethodAsDefault.mutateAsync("pm_123");
      });

      await vi.waitFor(() => {
        expect(stripeService.getPaymentMethods).toHaveBeenCalled();
      });
      expect(invalidateQueriesSpy).not.toHaveBeenCalled();

      resolvePaymentMethods([]);

      await vi.waitFor(() => {
        expect(invalidateQueriesSpy).toHaveBeenNthCalledWith(1, { queryKey: api.v1.getDefaultPaymentMethod.getKey() });
        expect(invalidateQueriesSpy).toHaveBeenNthCalledWith(3, { queryKey: api.v1.listOrganizations.getKey() });
      });
      expect(queryClient.getQueryData(QueryKeys.getPaymentMethodsKey())).toEqual([]);
    });

    it("still refreshes the organizations when the methods list fails to load", async () => {
      const stripeService = mock<StripeService>({
        setPaymentMethodAsDefault: vi.fn().mockResolvedValue(createMockPaymentMethod({ isDefault: true })),
        getPaymentMethods: vi.fn().mockRejectedValue(new Error("Stripe is unavailable"))
      });
      const api = createProxy({
        v1: { getDefaultPaymentMethod: vi.fn(), getWalletSettings: vi.fn(), listOrganizations: vi.fn() }
      }) as unknown as ApiService;
      const { result, queryClient } = setupQueryWithClient(() => usePaymentMutations(), {
        services: { stripe: () => stripeService, api: () => api }
      });
      const invalidateQueriesSpy = vi.spyOn(queryClient, "invalidateQueries");

      await act(async () => {
        await result.current.setPaymentMethodAsDefault.mutateAsync("pm_123");
      });

      await vi.waitFor(() => {
        expect(invalidateQueriesSpy).toHaveBeenCalledWith({ queryKey: api.v1.listOrganizations.getKey() });
      });
    });
  });
});
