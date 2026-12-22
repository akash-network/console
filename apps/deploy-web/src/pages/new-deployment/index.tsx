import { NewDeploymentPage } from "@src/components/new-deployment/NewDeploymentPage/NewDeploymentPage";
import { ReservationDeployProvider } from "@src/components/reservations/ReservationDeployContext";

export default function NewDeployment() {
  return (
    <ReservationDeployProvider>
      <NewDeploymentPage />
    </ReservationDeployProvider>
  );
}
