import { z } from "zod";

import { AppDetailPage } from "@src/components/apps/AppDetailPage/AppDetailPage";
import { defineServerSideProps } from "@src/lib/nextjs/defineServerSideProps/defineServerSideProps";
import { isFeatureEnabled } from "@src/lib/nextjs/pageGuards/pageGuards";

export default AppDetailPage;

export const getServerSideProps = defineServerSideProps({
  route: "/apps/[id]",
  schema: z.object({ params: z.object({ id: z.string().uuid() }) }),
  if: context => isFeatureEnabled("git_deployments", context),
  async handler({ params }) {
    return { props: { appId: params.id } };
  }
});
