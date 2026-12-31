import { UrlService } from "@src/utils/urlUtils";

const STORAGE_KEY = "auto-deploy-start";

/** Counted from the click, and a full page load has finished as late as 11 seconds after it. */
const MAX_START_AGE_MS = 60_000;

type HandedOverStart = { templateId: string; requestedAt: number };

let stopHandingOver: (() => void) | undefined;

/** Stored only once this page unloads, so a tab opened or duplicated from it never gets a copy. */
export function handOverAutoDeployStartOnUnload(templateId: string): void {
  dropAutoDeployStartHandover();
  const start: HandedOverStart = { templateId, requestedAt: Date.now() };
  const storeStart = () => withSessionStorage(storage => storage.setItem(STORAGE_KEY, JSON.stringify(start)));
  const storeStartForLastTime = () => {
    storeStart();
    stopHandingOver?.();
  };

  window.addEventListener("beforeunload", storeStart);
  window.addEventListener("pagehide", storeStartForLastTime);
  stopHandingOver = () => {
    window.removeEventListener("beforeunload", storeStart);
    window.removeEventListener("pagehide", storeStartForLastTime);
  };
}

export function dropAutoDeployStartHandover(): void {
  stopHandingOver?.();
  withSessionStorage(storage => storage.removeItem(STORAGE_KEY));
}

/** Any page load uses the start up, and only the load of the address its deploy button opens gets it. */
export function takeHandedOverAutoDeployStart(): string | null {
  if (typeof window === "undefined") return null;

  const start = withSessionStorage(removeStoredStart);
  if (!start || Date.now() - start.requestedAt > MAX_START_AGE_MS) return null;

  return isNavigationFromConsole() && isAutoDeployAddress(start.templateId) ? start.templateId : null;
}

function removeStoredStart(storage: Storage): HandedOverStart | null {
  const stored = storage.getItem(STORAGE_KEY);
  storage.removeItem(STORAGE_KEY);
  return stored && JSON.parse(stored);
}

/** A reload and a back or forward navigation have types of their own, and a typed or outside link has no console referrer. */
function isNavigationFromConsole(): boolean {
  const [navigation] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  return navigation?.type === "navigate" && document.referrer.startsWith(`${window.location.origin}/`);
}

function isAutoDeployAddress(templateId: string): boolean {
  return `${window.location.pathname}${window.location.search}` === UrlService.configureDeployment({ templateId, sdlStrategy: "default", bidStrategy: "auto" });
}

/** Blocked storage throws, which only costs the start surviving a full page load. */
function withSessionStorage<T>(operation: (storage: Storage) => T): T | undefined {
  try {
    return operation(window.sessionStorage);
  } catch {
    return undefined;
  }
}
