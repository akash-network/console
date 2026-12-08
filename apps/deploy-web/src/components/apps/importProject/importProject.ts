const IMPORT_PROJECT_STORAGE_KEY = "gitImportProjectId";

/** Session storage outlives the round trip through GitHub in the same tab, which comes back to a fixed address that cannot carry the project. */
export function rememberImportProject(projectId: string | undefined): void {
  try {
    if (projectId) window.sessionStorage.setItem(IMPORT_PROJECT_STORAGE_KEY, projectId);
    else window.sessionStorage.removeItem(IMPORT_PROJECT_STORAGE_KEY);
  } catch {
    return;
  }
}

export function recallImportProject(): string | undefined {
  try {
    return window.sessionStorage.getItem(IMPORT_PROJECT_STORAGE_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}
