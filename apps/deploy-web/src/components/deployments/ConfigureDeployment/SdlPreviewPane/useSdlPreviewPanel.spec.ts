import { describe, expect, it } from "bun:test";

import { useSdlPreviewPanel } from "./useSdlPreviewPanel";

import { act, renderHook } from "@testing-library/react";

describe(useSdlPreviewPanel.name, () => {
  it("opens and closes the preview panel", () => {
    const { result } = renderHook(() => useSdlPreviewPanel());

    act(() => result.current.open());
    expect(result.current.isOpen).toBe(true);

    act(() => result.current.close());
    expect(result.current.isOpen).toBe(false);
  });
});
