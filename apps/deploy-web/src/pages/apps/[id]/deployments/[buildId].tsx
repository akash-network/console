import { z } from "zod";

import { AppBuildPage } from "@src/components/apps/AppBuildPage/AppBuildPage";
import { defineServerSideProps } from "@src/lib/nextjs/defineServerSideProps/defineServerSideProps";
import { isFeatureEnabled } from "@src/lib/nextjs/pageGuards/pageGuards";

export default AppBuildPage;

export const getServerSideProps = defineServerSideProps({
  route: "/apps/[id]/deployments/[buildId]",
  schema: z.object({ params: z.object({ id: z.string().uuid(), buildId: z.string().uuid() }) }),
  if: context => isFeatureEnabled("git_deployments", context),
  async handler({ params }) {
    return { props: { appId: params.id, buildId: params.buildId } };
  }
});
