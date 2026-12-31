import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { DEPENDENCIES } from "./ReservationDeployContext";
import { ReservationDeployProvider } from "./ReservationDeployContext";
import { ReservationUnavailableNotice } from "./ReservationUnavailableNotice";

import { render, screen } from "@testing-library/react";

describe(ReservationUnavailableNotice.name, () => {
  it("tells a member opening a reservation link that the deployment runs on the open market, and why", () => {
    setup({ isDeniedToRole: true });

    const notice = screen.getByRole("alert");
    expect(notice).toHaveTextContent("This deployment won't run on the reservation and will be paid as a normal deployment.");
    expect(notice).toHaveTextContent("Only owners, admins and billing members can see the team's reservations.");
  });

  it("says why when the team's reservations fail to load", () => {
    setup({ isError: true });

    expect(screen.getByRole("alert")).toHaveTextContent("The team's reservations couldn't be loaded.");
  });

  it("says why when the reservation in the link isn't among the team's active ones", () => {
    setup({ reservations: [] });

    expect(screen.getByRole("alert")).toHaveTextContent("The reservation in the link wasn't found among the team's active reservations.");
  });

  it("says when the reservation in the link starts, if it hasn't yet", () => {
    setup({ reservations: [{ ...ACTIVE, startsAt: "2027-07-01" }] });

    expect(screen.getByRole("alert")).toHaveTextContent("The reservation in the link starts Jul 1, 2027; until then, deployments run on the open market.");
  });

  it("shows nothing while the deploy runs on the reservation", () => {
    const { container } = setup({ reservations: [ACTIVE] });

    expect(container).toBeEmptyDOMElement();
  });

  it("shows nothing with the reservations flag off, even for a member opening a reservation link", () => {
    const { container } = setup({ isEnabled: false, isDeniedToRole: true, isError: true });

    expect(container).toBeEmptyDOMElement();
  });

  function setup(input: { isEnabled?: boolean; isDeniedToRole?: boolean; isError?: boolean; reservations?: TeamReservation[] }) {
    const dependencies: typeof DEPENDENCIES = {
      useFlag: flag => flag === "reservations" && (input.isEnabled ?? true),
      useActiveOrganization: () => mock<ReturnType<typeof DEPENDENCIES.useActiveOrganization>>({ isError: false }),
      useRequestedReservationId: () => ACTIVE.id,
      useDraftId: () => undefined,
      useTeamReservationsQuery: () =>
        mock<ReturnType<typeof DEPENDENCIES.useTeamReservationsQuery>>({
          data: input.reservations,
          isError: !!input.isError,
          isDeniedToRole: !!input.isDeniedToRole
        }),
      useNow: () => new Date("2027-06-01T00:00:00.000Z")
    };

    return render(
      <ReservationDeployProvider dependencies={dependencies}>
        <ReservationUnavailableNotice />
      </ReservationDeployProvider>
    );
  }
});

const ACTIVE: TeamReservation = {
  id: "r1",
  providerAddress: "akash1first",
  gpuModel: "H100",
  gpuCount: 8,
  startsAt: "2027-01-01",
  endsAt: "2027-12-31",
  monthlyFeeCents: 100
};
