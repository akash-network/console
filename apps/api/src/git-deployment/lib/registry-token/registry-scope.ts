export const REGISTRY_ACTIONS = ["pull", "push"] as const;

export type RegistryAction = (typeof REGISTRY_ACTIONS)[number];

/** Console signs `delete` only for itself, to prune an App's images, and never grants it to a credential. */
export type SignedRegistryAction = RegistryAction | "delete";

/** One entry of a token's `access` claim, in the shape the registry reads it. */
export type RegistryAccess = { type: "repository"; name: string; actions: SignedRegistryAction[] };

/** `repository` is a repository name, or a namespace ending in `/*` that covers every repository below it. */
export type RegistryGrant = { repository: string; actions: readonly RegistryAction[] };

const MAX_REPOSITORY_NAME_LENGTH = 255;

export function appRepositoryOf(appId: string): string {
  return `apps/${appId}`;
}
const REPOSITORY_NAME = /^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)*$/;

/** Only repositories are ever granted, so `registry:catalog:*` and every other resource type a client asks for are dropped. */
export function grantRegistryAccess(scopes: readonly string[], grants: readonly RegistryGrant[]): RegistryAccess[] {
  const requested = new Map<string, Set<RegistryAction>>();

  for (const { name, actions } of scopes.flatMap(scope => scope.split(/\s+/)).flatMap(parseRepositoryScope)) {
    const allowed = allowedActionsOf(name, grants);
    const granted = requested.get(name) ?? new Set<RegistryAction>();

    actions.filter(action => allowed.has(action)).forEach(action => granted.add(action));
    requested.set(name, granted);
  }

  return [...requested]
    .filter(([, actions]) => actions.size > 0)
    .map(([name, actions]) => ({ type: "repository", name, actions: REGISTRY_ACTIONS.filter(action => actions.has(action)) }));
}

function parseRepositoryScope(scope: string): { name: string; actions: RegistryAction[] }[] {
  const typeEnd = scope.indexOf(":");
  const actionsStart = scope.lastIndexOf(":");
  const name = scope.slice(typeEnd + 1, actionsStart);

  if (scope.slice(0, typeEnd) !== "repository" || actionsStart <= typeEnd || !isRepositoryName(name)) return [];

  return [
    {
      name,
      actions: scope
        .slice(actionsStart + 1)
        .split(",")
        .filter(isRegistryAction)
    }
  ];
}

function isRepositoryName(name: string): boolean {
  return name.length <= MAX_REPOSITORY_NAME_LENGTH && REPOSITORY_NAME.test(name);
}

function isRegistryAction(action: string): action is RegistryAction {
  return (REGISTRY_ACTIONS as readonly string[]).includes(action);
}

function allowedActionsOf(name: string, grants: readonly RegistryGrant[]): Set<RegistryAction> {
  return new Set(grants.filter(grant => covers(grant.repository, name)).flatMap(grant => grant.actions));
}

function covers(repository: string, name: string): boolean {
  return repository.endsWith("/*") ? name.startsWith(repository.slice(0, -1)) : name === repository;
}
