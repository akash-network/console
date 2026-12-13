import type { AppTypedContext } from "../defineServerSideProps/defineServerSideProps";
import { isAuthenticated } from "../pageGuards/pageGuards";

export async function resolveHomePath(context: AppTypedContext): Promise<string> {
  const { urlService } = context.services;

  return (await isAuthenticated(context)) ? urlService.projects() : urlService.deploymentList();
}
