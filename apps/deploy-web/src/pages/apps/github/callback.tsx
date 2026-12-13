import { z } from "zod";

import { GithubCallbackPage } from "@src/components/apps/GithubCallbackPage/GithubCallbackPage";
import { defineServerSideProps } from "@src/lib/nextjs/defineServerSideProps/defineServerSideProps";
import { isFeatureEnabled } from "@src/lib/nextjs/pageGuards/pageGuards";

export default GithubCallbackPage;

const GithubValue = z.string().max(2000).optional();

export const getServerSideProps = defineServerSideProps({
  route: "/apps/github/callback",
  schema: z.object({ query: z.object({ installation_id: GithubValue, code: GithubValue, state: GithubValue }) }),
  if: context => isFeatureEnabled("git_deployments", context),
  async handler({ query }) {
    return { props: { installationId: query.installation_id ?? null, code: query.code ?? null, state: query.state ?? null } };
  }
});
