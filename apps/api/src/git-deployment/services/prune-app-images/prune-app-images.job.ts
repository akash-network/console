import { type EnqueueOptions, type Job, JOB_NAME } from "@src/core";

/** Gathers the builds of a burst that end close together into one run. */
export const PRUNE_APP_IMAGES_DELAY_MS = 60_000;

/** Deletes the images in an App's registry repository that no build Console keeps still needs. */
export class PruneAppImages implements Job {
  static readonly [JOB_NAME] = "PruneAppImages";
  readonly name = PruneAppImages[JOB_NAME];
  readonly version = 1;

  constructor(public readonly data: { appId: string }) {}
}

export function pruneAppImagesKeyFor(appId: string): string {
  return `pruneAppImages.${appId}`;
}

export function pruneAppImagesOptionsFor(appId: string, now = Date.now()): EnqueueOptions {
  return { singletonKey: pruneAppImagesKeyFor(appId), startAfter: new Date(now + PRUNE_APP_IMAGES_DELAY_MS) };
}
