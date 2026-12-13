import { ImportAppPage } from "@src/components/apps/ImportAppPage/ImportAppPage";
import { defineServerSideProps } from "@src/lib/nextjs/defineServerSideProps/defineServerSideProps";
import { isFeatureEnabled } from "@src/lib/nextjs/pageGuards/pageGuards";

export default ImportAppPage;

export const getServerSideProps = defineServerSideProps({
  route: "/apps/new",
  if: context => isFeatureEnabled("git_deployments", context)
});
