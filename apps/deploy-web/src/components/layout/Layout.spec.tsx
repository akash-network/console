import type { ReactNode } from "react";
import { FormattedNumber } from "react-intl";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { afterEach, describe, expect, it, vi } from "bun:test";

import Layout, { DEPENDENCIES, Loading } from "./Layout";

import { render, screen } from "@testing-library/react";
import { MockComponents } from "@tests/unit/mocks";

/** viewBox of the animated akash mark, which must stay exclusive to the boot-loading curtain. */
const AKASH_MARK_VIEW_BOX = "0 0 481 420";

describe("Layout", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reserves the loading indicator space when no isLoading prop is provided", () => {
    const { dependencies } = setup({});

    expect(dependencies.LinearLoadingSkeleton).toHaveBeenCalledWith(expect.objectContaining({ isLoading: false }), expect.anything());
  });

  it("shows the loading indicator when isLoading is true", () => {
    const { dependencies } = setup({ isLoading: true });

    expect(dependencies.LinearLoadingSkeleton).toHaveBeenCalledWith(expect.objectContaining({ isLoading: true }), expect.anything());
  });

  it("renders children", () => {
    setup({ children: <div>page content</div> });

    expect(screen.getByText("page content")).toBeInTheDocument();
  });

  it("wraps children in the padded page container by default", () => {
    setup({ children: <div>page content</div> });

    expect(screen.getByText("page content").parentElement).toHaveClass("container");
  });

  it("renders children in the given container classes when disableContainer is set", () => {
    setup({ children: <div>page content</div>, disableContainer: true, containerClassName: "flex h-page-viewport" });

    const wrapper = screen.getByText("page content").parentElement;
    expect(wrapper).not.toHaveClass("container");
    expect(wrapper).toHaveClass("flex", "h-page-viewport");
  });

  it("makes room on wide screens for the docked assistant panel", () => {
    const { container } = setup({ children: <div>page content</div> });

    expect(container.firstElementChild).toHaveClass("lg:pr-[var(--assistant-panel-width,0px)]");
  });

  it("renders the top navigation", () => {
    const { dependencies } = setup({});

    expect(dependencies.TopNav).toHaveBeenCalledWith(expect.objectContaining({ minimal: false }), expect.anything());
  });

  it("formats children with the locale of a POSIX browser language instead of crashing", async () => {
    setup({ children: <FormattedNumber value={1234.5} />, browserLanguage: "de-DE@posix" });

    expect(await screen.findByText("1.234,5")).toBeInTheDocument();
  });

  function setup(input: { isLoading?: boolean; children?: ReactNode; disableContainer?: boolean; containerClassName?: string; browserLanguage?: string }) {
    vi.spyOn(navigator, "language", "get").mockReturnValue(input.browserLanguage ?? "en-US");

    const dependencies = MockComponents(DEPENDENCIES, {
      useOnboardingChrome: () => mock<ReturnType<typeof DEPENDENCIES.useOnboardingChrome>>({ isStripped: false }),
      useTopBanner: () => mock<ReturnType<typeof DEPENDENCIES.useTopBanner>>({ hasBanner: false })
    });

    const view = render(
      <Layout isLoading={input.isLoading} disableContainer={input.disableContainer} containerClassName={input.containerClassName} dependencies={dependencies}>
        {input.children}
      </Layout>
    );

    return { dependencies, container: view.container };
  }
});

describe(Loading.name, () => {
  it("renders the shared spinner", () => {
    setup({});

    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("does not render the animated akash mark, which is reserved for boot loading", () => {
    const { container } = setup({});

    expect(container.querySelector(`svg[viewBox="${AKASH_MARK_VIEW_BOX}"]`)).toBeNull();
  });

  it("renders the given text", () => {
    setup({ text: "Loading settings..." });

    expect(screen.getByText("Loading settings...")).toBeInTheDocument();
  });

  it("exposes the given test id", () => {
    setup({ testId: "loading-blocker" });

    expect(screen.getByTestId("loading-blocker")).toBeInTheDocument();
  });

  function setup(input: { text?: string; testId?: string }) {
    return render(<Loading text={input.text} testId={input.testId} />);
  }
});
