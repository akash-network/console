import { ConfigureDeployment } from "@src/components/deployments/ConfigureDeployment/ConfigureDeployment/ConfigureDeployment";
import { ReservationDeployProvider } from "@src/components/reservations/ReservationDeployContext";
import { defineServerSideProps } from "@src/lib/nextjs/defineServerSideProps/defineServerSideProps";

export default function ConfigureDeploymentPage() {
  return (
    <ReservationDeployProvider>
      <ConfigureDeployment />
    </ReservationDeployProvider>
  );
}

export const getServerSideProps = defineServerSideProps({
  route: "/new-deployment/configure"
});
