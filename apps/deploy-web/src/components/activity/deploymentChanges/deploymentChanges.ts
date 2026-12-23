import { z } from "zod";

import { listOf } from "@src/components/activity/activityLabels/activityLabels";
import { capitalizeFirstLetter } from "@src/utils/stringUtils";

const NamesSchema = z.array(z.string());

/** Settings stay plain strings, so a setting the api names after this app was built drops out of the text rather than the whole change. */
const DeploymentChangesSchema = z.object({
  name: z.object({ from: z.string().nullable(), to: z.string() }).optional(),
  services: z
    .array(
      z.object({
        service: z.string(),
        image: z.string().optional(),
        previousImage: z.string().optional(),
        addedEnv: NamesSchema.optional(),
        changedEnv: NamesSchema.optional(),
        removedEnv: NamesSchema.optional(),
        settings: NamesSchema.optional()
      })
    )
    .optional()
});

export type DeploymentChanges = z.infer<typeof DeploymentChangesSchema>;

type ServiceChanges = NonNullable<DeploymentChanges["services"]>[number];

const SETTING_LABELS = new Map([
  ["command", "the command"],
  ["args", "the arguments"],
  ["credentials", "the registry credentials"],
  ["expose", "the exposed ports"],
  ["storage", "the storage"]
]);

/** The team feed types its payload loosely, so its changes are read only when they hold the shape the api writes. */
export function readDeploymentChanges(value: unknown): DeploymentChanges | undefined {
  const parsed = DeploymentChangesSchema.safeParse(value);

  return parsed.success ? parsed.data : undefined;
}

/** Names what an update changed, one sentence per service, and undefined when it names nothing, as for an update that only replaced secret values. */
export function describeDeploymentChanges(changes: DeploymentChanges | undefined): string | undefined {
  const sentences = [...(changes?.name ? [renameSentenceOf(changes.name)] : []), ...(changes?.services ?? []).flatMap(serviceSentenceOf)];

  return sentences.length > 0 ? sentences.join(" ") : undefined;
}

export function renameTitleOf({ from, to }: NonNullable<DeploymentChanges["name"]>): string {
  return from ? `Renamed “${from}” to “${to}”` : `Named a deployment “${to}”`;
}

function renameSentenceOf({ from, to }: NonNullable<DeploymentChanges["name"]>): string {
  return from ? `Renamed from “${from}”.` : `Named “${to}”.`;
}

function serviceSentenceOf({ service, image, previousImage, addedEnv = [], changedEnv = [], removedEnv = [], settings = [] }: ServiceChanges): string[] {
  const settingLabels = settings.flatMap(setting => SETTING_LABELS.get(setting) ?? []);
  const clauses = [
    ...(image ? [imageClauseOf(image, previousImage)] : []),
    ...(addedEnv.length > 0 ? [`added ${listOf(addedEnv)}`] : []),
    ...(changedEnv.length > 0 ? [`changed ${listOf(changedEnv)}`] : []),
    ...(removedEnv.length > 0 ? [`removed ${listOf(removedEnv)}`] : []),
    ...(settingLabels.length > 0 ? [`changed ${listOf(settingLabels)}`] : [])
  ];

  return clauses.length > 0 ? [`${capitalizeFirstLetter(joinedClauses(clauses))} in ${service}.`] : [];
}

function imageClauseOf(image: string, previousImage: string | undefined): string {
  if (!previousImage) {
    return `set the image to ${shortImageOf(image)}`;
  }

  const [previousName, name] = shortImagePairOf(previousImage, image);

  return previousName === name ? `changed the image from ${previousImage} to ${image}` : `changed the image from ${previousName} to ${name}`;
}

function shortImagePairOf(previousImage: string, image: string): [string, string] {
  const repository = repositoryOf(image);
  if (repositoryOf(previousImage) !== repository) return [shortImageOf(previousImage), shortImageOf(image)];

  const repositoryPath = repository.slice(0, repository.lastIndexOf("/") + 1);

  return [shortImageOf(previousImage).replace(repositoryPath, ""), shortImageOf(image).replace(repositoryPath, "")];
}

function repositoryOf(image: string): string {
  return image.split("@")[0].replace(/:[^/]*$/, "");
}

/** A digest-pinned reference, as Git deployments write, runs past 100 characters, so it is named the way `docker images` names an image ID. */
function shortImageOf(image: string): string {
  const digest = image.match(/@sha256:([0-9a-f]{12})[0-9a-f]{52}$/)?.[1];

  return digest ? `sha256:${digest}` : withShortTagCommitHash(image);
}

function withShortTagCommitHash(image: string): string {
  return image.replace(/(:(?:[\w.-]*[_.-])?[0-9a-f]{7})[0-9a-f]{33}$/, "$1");
}

function joinedClauses(clauses: string[]): string {
  return clauses.length === 1 ? clauses[0] : `${clauses.slice(0, -1).join(", ")} and ${clauses[clauses.length - 1]}`;
}
