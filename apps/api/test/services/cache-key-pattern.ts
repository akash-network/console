const REGEX_SPECIAL_CHARACTERS = /[.*+?^${}()|[\]\\]/g;

export function cacheKeyPatternToRegExp(pattern: string): RegExp {
  const literalSegments = pattern.split("*").map(segment => segment.replace(REGEX_SPECIAL_CHARACTERS, "\\$&"));
  return new RegExp(`^${literalSegments.join(".*")}$`);
}
