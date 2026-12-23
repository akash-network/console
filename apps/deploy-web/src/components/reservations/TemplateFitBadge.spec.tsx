import { describe, expect, it } from "vitest";

import { TemplateFitBadge } from "./TemplateFitBadge";

import { render, screen } from "@testing-library/react";

describe(TemplateFitBadge.name, () => {
  it.each([
    ["fits", "bg-green-600"],
    ["substitute", "bg-amber-500"],
    ["short", "bg-muted-foreground"]
  ] as const)("shows a %s fit with its dot and a preview mark", (tone, dotClass) => {
    const { container } = render(<TemplateFitBadge fit={{ tone, label: "Fits your reservation" }} />);

    expect(screen.getByText("Fits your reservation")).toBeInTheDocument();
    expect(screen.getByText("· Preview data")).toBeInTheDocument();
    expect(container.querySelector("[aria-hidden='true']")).toHaveClass(dotClass);
  });
});
