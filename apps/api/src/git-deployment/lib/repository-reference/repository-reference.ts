export type RepositoryReference = { owner: string; name: string };

const OWNER = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})";
const NAME = "[A-Za-z0-9_.-]{1,100}";
const SHORT_FORM = new RegExp(`^(${OWNER})/(${NAME})$`);
const URL_FORM = new RegExp(`^https://github\\.com/(${OWNER})/(${NAME}?)(?:\\.git)?/?$`);

/** Repository names come from users and from GitHub, so only the characters GitHub itself allows ever reach a URL built from one. */
export function parseRepositoryReference(input: string): RepositoryReference | undefined {
  const trimmed = input.trim();
  const match = URL_FORM.exec(trimmed) ?? SHORT_FORM.exec(trimmed.replace(/\.git$/, ""));

  if (!match || match[2] === "." || match[2] === "..") return undefined;

  return { owner: match[1], name: match[2] };
}

export function toRepositoryName({ owner, name }: RepositoryReference): string {
  return `${owner}/${name}`;
}
