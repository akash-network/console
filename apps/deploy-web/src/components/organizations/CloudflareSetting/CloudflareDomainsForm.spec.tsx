import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DEPENDENCIES } from "./CloudflareDomainsForm";
import { CloudflareDomainsForm } from "./CloudflareDomainsForm";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const DOMAINS = ["example.com", "example.org", "shop.net"];

describe(CloudflareDomainsForm.name, () => {
  it("saves exactly the domains that are ticked", async () => {
    const { user, chooseDomains } = setup({ chosenDomains: ["example.com"] });
    expect(screen.getByRole("checkbox", { name: "example.com" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "example.org" })).not.toBeChecked();

    await user.click(screen.getByText("example.org"));
    await user.click(screen.getByText("shop.net"));
    await user.click(screen.getByText("example.com"));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(chooseDomains).toHaveBeenCalledWith({ data: { domains: ["example.org", "shop.net"] } }, expect.anything());
  });

  it("leaves out a chosen domain that is no longer in the account", async () => {
    const { user, chooseDomains } = setup({ chosenDomains: ["gone.com", "shop.net"] });

    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(chooseDomains).toHaveBeenCalledWith({ data: { domains: ["shop.net"] } }, expect.anything());
  });

  it("can't be saved or left without a domain on the first visit", () => {
    setup({ isFirstVisit: true });

    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
  });

  it("closes once saved", async () => {
    const { user, chooseDomains, onClose, enqueueSnackbar } = setup({ chosenDomains: ["shop.net"] });
    chooseDomains.mockImplementation((input, options) => options?.onSuccess?.(mock(), input, undefined));

    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(enqueueSnackbar.mock.lastCall?.[0].props.title).toBe("Domains saved");
    expect(onClose).toHaveBeenCalled();
  });

  it("says why the domains weren't saved until the choice changes", async () => {
    const { user, chooseDomains, onClose } = setup({ chosenDomains: ["shop.net"] });
    chooseDomains.mockImplementation((input, options) => options?.onError?.(apiError("Cloudflare doesn't let Console update shop.net."), input, undefined));

    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByText("Cloudflare doesn't let Console update shop.net.")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByText("example.com"));
    expect(screen.queryByText("Cloudflare doesn't let Console update shop.net.")).not.toBeInTheDocument();
  });

  it("falls back to its own words when the refusal has none", async () => {
    const { user, chooseDomains } = setup({ chosenDomains: ["shop.net"] });
    chooseDomains.mockImplementation((input, options) => options?.onError?.(new Error("Network Error"), input, undefined));

    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(screen.getByText("Couldn't save the domains. Try again in a moment.")).toBeInTheDocument();
  });

  it("goes back without saving on Cancel", async () => {
    const { user, chooseDomains, onClose } = setup({ chosenDomains: ["shop.net"] });

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onClose).toHaveBeenCalled();
    expect(chooseDomains).not.toHaveBeenCalled();
  });

  it("can't be changed while saving", () => {
    setup({ chosenDomains: ["shop.net"], isPending: true });

    expect(screen.getByRole("checkbox", { name: "shop.net" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  });

  it("offers no search for a short list", () => {
    setup({ domains: numberedDomains(8) });

    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  });

  it("finds a domain in a long list and keeps what was ticked before", async () => {
    const { user, chooseDomains } = setup({ domains: [...numberedDomains(8), "shop.net"], chosenDomains: ["domain-1.com"] });

    await user.type(screen.getByRole("searchbox", { name: "Search domains" }), " SHOP");
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    await user.click(screen.getByRole("checkbox", { name: "shop.net" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(chooseDomains).toHaveBeenCalledWith({ data: { domains: ["domain-1.com", "shop.net"] } }, expect.anything());
  });

  it("says when no domain matches the search", async () => {
    const { user } = setup({ domains: numberedDomains(9) });

    await user.type(screen.getByRole("searchbox"), "zzz");

    expect(screen.getByText("No domain matches.")).toBeInTheDocument();
  });

  it("says when the account has no domains", () => {
    setup({ domains: [] });

    expect(screen.getByText("This Cloudflare account has no domains.")).toBeInTheDocument();
  });

  it("allows 50 domains and no more", async () => {
    const domains = numberedDomains(51);
    const { user } = setup({ domains, chosenDomains: domains.slice(0, 50) });
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();

    await user.click(screen.getByRole("checkbox", { name: domains[50] }));

    expect(screen.getByText("Choose up to 50 domains.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("shows that the domains are loading", () => {
    setup({ domains: null });

    expect(screen.getByRole("status", { name: "Loading your domains" })).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("offers another try when the domains can't be loaded", async () => {
    const { user, refetch } = setup({ domains: null, error: apiError("Cloudflare is unavailable.") });

    expect(screen.getByRole("alert")).toHaveTextContent("Cloudflare is unavailable.");
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(refetch).toHaveBeenCalled();
  });

  it("can be left when the domains can't be loaded", async () => {
    const { user, onClose } = setup({ domains: null, error: apiError("Cloudflare is unavailable.") });

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onClose).toHaveBeenCalled();
  });

  it("can't be left when the domains can't be loaded on the first visit", () => {
    setup({ domains: null, isFirstVisit: true, error: apiError("Cloudflare is unavailable.") });

    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
  });

  it("offers to connect again once Cloudflare withdrew the access", () => {
    setup({ domains: null, error: apiError("Connect it again.", "cloudflare_needs_reconnecting") });

    expect(screen.getByRole("alert")).toHaveTextContent("Connect it again.");
    expect(screen.getByRole("button", { name: "Connect again" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("offers to connect again when that shows only while saving", () => {
    setup({ chosenDomains: ["shop.net"], savingError: apiError("Connect it again.", "cloudflare_needs_reconnecting") });

    expect(screen.getByRole("button", { name: "Connect again" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });

  it.each([
    { shownBy: "reading the domains", input: { domains: null, error: apiError("Connect it again.", "cloudflare_needs_reconnecting") } },
    { shownBy: "saving them", input: { savingError: apiError("Connect it again.", "cloudflare_needs_reconnecting") } }
  ])("offers an API token instead when $shownBy shows the access is gone and Console can't be authorized", async ({ input }) => {
    const { user, onUseToken } = setup({ ...input, canAuthorize: false });
    expect(screen.queryByRole("button", { name: "Connect again" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Use an API token" }));

    expect(onUseToken).toHaveBeenCalled();
  });

  it("moves focus into the list once a button opened it", () => {
    setup({});

    expect(screen.getByRole("checkbox", { name: "example.com" })).toHaveFocus();
  });

  it("moves focus to the search of a long list, once it has loaded", () => {
    const { showDomains } = setup({ domains: null });
    expect(document.body).toHaveFocus();

    showDomains(numberedDomains(9));

    expect(screen.getByRole("searchbox")).toHaveFocus();
  });

  it("leaves focus where the user has moved it while the domains loaded", () => {
    const { showDomains } = setup({ domains: null });
    const elsewhere = document.body.appendChild(document.createElement("button"));
    onTestFinished(() => elsewhere.remove());
    elsewhere.focus();

    showDomains(DOMAINS);

    expect(elsewhere).toHaveFocus();
  });

  it("takes no focus when it is part of the page rather than opened by a button", () => {
    setup({ isFirstVisit: true });

    expect(document.body).toHaveFocus();
  });

  it("shows it is loading again during another try", () => {
    setup({ domains: null, error: new Error("Network Error"), isFetching: true });

    expect(screen.getByRole("status", { name: "Loading your domains" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  function numberedDomains(count: number) {
    return Array.from({ length: count }, (_, index) => `domain-${index + 1}.com`);
  }

  function apiError(message: string, code?: string) {
    return new ApiError(422, { message, code }, "PUT /v1/cloudflare-connection/domains → 422");
  }

  function setup(input: {
    domains?: string[] | null;
    chosenDomains?: string[];
    canAuthorize?: boolean;
    isFirstVisit?: boolean;
    isPending?: boolean;
    isFetching?: boolean;
    error?: Error;
    savingError?: Error;
  }) {
    const refetch = vi.fn();
    const onClose = vi.fn();
    const onUseToken = vi.fn();
    let domains = input.domains;
    const enqueueSnackbar = vi.fn();
    const chooseDomains = vi.fn<ReturnType<typeof DEPENDENCIES.useChooseCloudflareDomainsMutation>["mutate"]>();
    const dependencies: typeof DEPENDENCIES = {
      useCloudflareDomainsQuery: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useCloudflareDomainsQuery>>(), {
          data: domains === null ? undefined : domains ?? DOMAINS,
          error: input.error ?? null,
          isError: !!input.error,
          isFetching: input.isFetching ?? false,
          refetch
        }),
      useChooseCloudflareDomainsMutation: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useChooseCloudflareDomainsMutation>>(), {
          mutate: chooseDomains,
          isPending: input.isPending ?? false,
          error: input.savingError ?? null
        }),
      AuthorizeCloudflareButton: ({ children }) => <button type="button">{children}</button>,
      useSnackbar: () => mock<ReturnType<typeof DEPENDENCIES.useSnackbar>>({ enqueueSnackbar })
    };
    const form = () => (
      <CloudflareDomainsForm
        chosenDomains={input.chosenDomains ?? []}
        canAuthorize={input.canAuthorize ?? true}
        onUseToken={onUseToken}
        onClose={input.isFirstVisit ? undefined : onClose}
        dependencies={dependencies}
      />
    );
    const { rerender } = render(form());
    const showDomains = (loaded: string[]) => {
      domains = loaded;
      rerender(form());
    };

    return { showDomains, onUseToken, user: userEvent.setup(), chooseDomains, enqueueSnackbar, onClose, refetch };
  }
});
