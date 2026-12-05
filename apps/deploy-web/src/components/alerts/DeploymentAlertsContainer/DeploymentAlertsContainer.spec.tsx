import React from "react";
import { createProxy } from "@akashnetwork/react-query-proxy";
import { CustomSnackbarProvider } from "@akashnetwork/ui/context";
import { describe, expect, it, vi } from "bun:test";

import type { ChildrenProps, ContainerInput } from "@src/components/alerts/DeploymentAlertsContainer/DeploymentAlertsContainer";
import { DeploymentAlertsContainer } from "@src/components/alerts/DeploymentAlertsContainer/DeploymentAlertsContainer";
import { UACT_DENOM } from "@src/config/denom.config";
import { queryClient } from "@src/queries";
import { createApiSdk } from "@src/services/api-sdk/createApiSdk";
import { deploymentToDto } from "@src/utils/deploymentDetailUtils";

import { act, render, screen } from "@testing-library/react";
import { buildRpcDeployment } from "@tests/seeders/deployment";
import { buildNotificationChannel } from "@tests/seeders/notificationChannel";
import { createContainerTestingChildCapturer } from "@tests/unit/container-testing-child-capturer";
import { jsonResponse } from "@tests/unit/jsonResponse";
import { TestContainerProvider } from "@tests/unit/TestContainerProvider";

describe(DeploymentAlertsContainer.name, () => {
  it("triggers deployment alert request with the correct values", async () => {
    const { mockFetch, input, child, dseq } = await setup();

    await act(() => child.upsert(input));

    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining(`/v1/deployment-alerts/${dseq}`),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ data: input })
      })
    );
    await vi.waitFor(() => {
      expect(screen.getByTestId("alert-config-success-notification")).toBeInTheDocument();
    });
  });

  it("shows error notification on failed request", async () => {
    const { mockFetch, input, child } = await setup();

    mockFetch.mockRejectedValue(new Error("API Error"));

    await act(() => child.upsert(input));

    expect(screen.queryByTestId("alert-config-error-notification")).toBeInTheDocument();
  });

  it("handles deployment closed alert configuration", async () => {
    const { mockFetch, child, dseq } = await setup();
    const input: ContainerInput = {
      alerts: {
        deploymentClosed: {
          enabled: true,
          notificationChannelId: buildNotificationChannel().id
        }
      }
    };

    await act(() => child.upsert(input));

    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining(`/v1/deployment-alerts/${dseq}`),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ data: input })
      })
    );
  });

  it("invalidates queries on successful mutation", async () => {
    const { mockFetch, input, child } = await setup();
    const invalidateQueriesSpy = vi.spyOn(queryClient, "invalidateQueries");

    await act(() => child.upsert(input));

    expect(mockFetch).toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(invalidateQueriesSpy).toHaveBeenCalled();
    });
  });

  it("reloads the deployment alerts on refetch", async () => {
    const { mockFetch, child, dseq } = await setup();
    const alertsRequestCount = () => mockFetch.mock.calls.filter(([url]) => String(url).includes(`/v1/deployment-alerts/${dseq}`)).length;
    const initialRequestCount = alertsRequestCount();

    await act(() => child.refetch());

    await vi.waitFor(() => {
      expect(alertsRequestCount()).toBe(initialRequestCount + 1);
    });
  });

  async function setup() {
    const rpcDeployment = buildRpcDeployment({
      denom: UACT_DENOM,
      escrow_account: { state: { funds: [{ denom: UACT_DENOM, amount: "5000000.000000000000000000" }] } }
    });
    const deployment = deploymentToDto(rpcDeployment);
    const dseq = deployment.dseq;
    const input: ContainerInput = {
      alerts: {
        deploymentClosed: {
          enabled: true,
          notificationChannelId: buildNotificationChannel().id
        }
      }
    };

    const mockFetch = vi.fn((..._args: Parameters<typeof fetch>) => Promise.resolve(jsonResponse({ dseq, alerts: {} })));

    const services = {
      queryClient: () => queryClient,
      api: () => createProxy(createApiSdk({ baseUrl: "", fetch: mockFetch }))
    };

    const childCapturer = createContainerTestingChildCapturer<ChildrenProps>();

    render(
      <CustomSnackbarProvider>
        <TestContainerProvider services={services}>
          <DeploymentAlertsContainer deployment={deployment}>{childCapturer.renderChild}</DeploymentAlertsContainer>
        </TestContainerProvider>
      </CustomSnackbarProvider>
    );

    return { mockFetch, input, child: await childCapturer.awaitChild(), dseq };
  }
});
