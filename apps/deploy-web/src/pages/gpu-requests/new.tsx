import { z } from "zod";

import { GpuRequestsPage } from "@src/components/gpu-requests/GpuRequestsPage/GpuRequestsPage";
import { defineServerSideProps } from "@src/lib/nextjs/defineServerSideProps/defineServerSideProps";

export default GpuRequestsPage;

export const getServerSideProps = defineServerSideProps({
  route: "/gpu-requests/new",
  schema: z.object({
    query: z.object({
      reservation: z.string().min(1).optional()
    })
  }),
  async handler({ query }) {
    return {
      props: query.reservation ? { capacityForReservationId: query.reservation } : {}
    };
  }
});
