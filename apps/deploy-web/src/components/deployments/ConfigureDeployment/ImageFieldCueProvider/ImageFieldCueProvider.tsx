import { createContext, useContext } from "react";

/** Points the user at a service's image field: on arrival it only takes the focus, after a refused submit it is also scrolled to. */
export interface ImageFieldCue {
  serviceId: string;
  reason: "arrival" | "refused_submit";
}

export interface ImageFieldCueContextValue {
  cue: ImageFieldCue | null;
  /** Drops the cue once the image field has taken the focus, so a card that mounts again later does not take it back. */
  onCueFollowed: () => void;
}

const NO_IMAGE_FIELD_CUE: ImageFieldCueContextValue = { cue: null, onCueFollowed: () => undefined };

const ImageFieldCueContext = createContext<ImageFieldCueContextValue>(NO_IMAGE_FIELD_CUE);

export const ImageFieldCueProvider = ImageFieldCueContext.Provider;

export function useImageFieldCue(): ImageFieldCueContextValue {
  return useContext(ImageFieldCueContext);
}
