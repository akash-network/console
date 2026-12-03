import { atomWithStorage } from "jotai/utils";

export type DeploymentsViewMode = "grid" | "list";

export const deploymentsViewModeAtom = atomWithStorage<DeploymentsViewMode>("deploymentsViewMode", "grid");

export const deploymentsArchiveOpenAtom = atomWithStorage<boolean>("deploymentsArchiveOpen", true, undefined, { getOnInit: true });
