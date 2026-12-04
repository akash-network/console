import { z } from "zod";

import { GpuRequestsPage } from "@src/components/gpu-requests/GpuRequestsPage/GpuRequestsPage";
import { defineServerSideProps } from "@src/lib/nextjs/defineServerSideProps/defineServerSideProps";

export default GpuRequestsPage;

export const getServerSideProps = defineServerSideProps({
  route: "/gpu-requests/[id]",
  schema: z.object({
    params: z.object({
      id: z.string().min(1)
    })
  }),
  async handler({ params }) {
    return {
      props: {
        requestId: params.id
      }
    };
  }
});
