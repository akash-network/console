import { ReservationPage } from "@src/components/reservations/ReservationPage";
import { defineServerSideProps } from "@src/lib/nextjs/defineServerSideProps/defineServerSideProps";

export default ReservationPage;

export const getServerSideProps = defineServerSideProps({
  route: "/reservation"
});
