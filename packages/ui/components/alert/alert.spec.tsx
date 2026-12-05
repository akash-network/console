import { describe, expect, it } from "bun:test";

import { Alert } from "./alert";

import { render, screen } from "@testing-library/react";

describe("Alert", () => {
  it("renders components", () => {
    render(<Alert>Hello</Alert>);
    expect(screen.getByText("Hello")).toBeInTheDocument();
  });
});
