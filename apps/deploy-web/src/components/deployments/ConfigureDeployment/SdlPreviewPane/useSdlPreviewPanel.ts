import { useCallback } from "react";
import { useAtom } from "jotai";

import sdlStore from "@src/store/sdlStore";

export function useSdlPreviewPanel() {
  const [isOpen, setIsOpen] = useAtom(sdlStore.sdlPreviewOpen);
  const open = useCallback(() => setIsOpen(true), [setIsOpen]);
  const close = useCallback(() => setIsOpen(false), [setIsOpen]);

  return { isOpen, open, close };
}
