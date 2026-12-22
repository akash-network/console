import { describe, expect, it, vi } from "vitest";

import { ReservationCapacityCard } from "./ReservationCapacityCard";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

describe(ReservationCapacityCard.name, () => {
  it("lists free GPUs per reserved model, marked as a preview", () => {
    setup();

    expect(screen.getByText("H100").nextSibling).toHaveTextContent("12 of 12");
    expect(screen.getByText("A100").nextSibling).toHaveTextContent("2 of 2");
    expect(screen.getByText("Preview data")).toBeInTheDocument();
  });

  it("opens a capacity request and links to the reservation", async () => {
    const { onRequestCapacity } = setup();

    await userEvent.click(screen.getByRole("button", { name: "Request capacity" }));
    expect(onRequestCapacity).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "View reservation" })).toHaveAttribute("href", "/reservation?id=r1");
  });

  function setup() {
    const onRequestCapacity = vi.fn();
    const provider = { reservationId: "r1", address: "akash1first", gpuModel: "H100", reserved: 8, free: 8, features: [] };
    render(
      <ReservationCapacityCard
        reservationId="r1"
        onRequestCapacity={onRequestCapacity}
        providers={[
          provider,
          { ...provider, reservationId: "r2", address: "akash1second", reserved: 4, free: 4 },
          { ...provider, reservationId: "r3", gpuModel: "A100", reserved: 2, free: 2 }
        ]}
      />
    );
    return { onRequestCapacity };
  }
});
