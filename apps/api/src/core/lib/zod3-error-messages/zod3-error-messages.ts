import { z } from "@hono/zod-openapi";

type RawIssue = Parameters<z.core.$ZodErrorMap>[0];

/** API clients read zod's default messages in validation error responses, so they keep the zod 3 English wording rather than zod 4's. */
export const zod3ErrorMessages: z.core.$ZodErrorMap = issue => {
  switch (issue.code) {
    case "invalid_type":
      return invalidTypeMessage(issue.expected, issue.input);
    case "invalid_value":
      return invalidValueMessage(issue);
    case "unrecognized_keys":
      return `Unrecognized key(s) in object: ${joinValues(issue.keys, ", ")}`;
    case "invalid_union":
      return "options" in issue && Array.isArray(issue.options) ? `Invalid discriminator value. Expected ${joinValues(issue.options)}` : "Invalid input";
    case "invalid_format":
      return invalidFormatMessage(issue);
    case "too_small":
      return tooSmallMessage(issue.origin, issue.minimum, issue.inclusive, issue.exact);
    case "too_big":
      return tooBigMessage(issue.origin, issue.maximum, issue.inclusive, issue.exact);
    case "invalid_key":
      return issue.issues[0]?.message ?? "Invalid input";
    case "not_multiple_of":
      return `Number must be a multiple of ${issue.divisor}`;
    default:
      return "Invalid input";
  }
};

export function installZod3ErrorMessages(): void {
  z.config({ customError: zod3ErrorMessages });
}

const ZOD3_EXPECTED_TYPE_NAMES: Record<string, string> = { record: "object", tuple: "array" };

function invalidTypeMessage(expected: string, input: unknown): string {
  if (input === undefined) return "Required";
  if (expected === "int") return "Expected integer, received float";
  if (expected === "number" && (input === Infinity || input === -Infinity)) return "Number must be finite";
  if (expected === "date" && input instanceof Date) return "Invalid date";
  return `Expected ${ZOD3_EXPECTED_TYPE_NAMES[expected] ?? expected}, received ${parsedTypeOf(input)}`;
}

function invalidValueMessage(issue: Extract<RawIssue, { code: "invalid_value" }>): string {
  if (issue.inst instanceof z.ZodLiteral) {
    return `Invalid literal value, expected ${JSON.stringify(issue.values[0], stringifyBigInt)}`;
  }

  if (typeof issue.input !== "string") return invalidTypeMessage(joinValues(issue.values), issue.input);

  return `Invalid enum value. Expected ${joinValues(issue.values)}, received '${issue.input}'`;
}

function invalidFormatMessage(issue: Extract<RawIssue, { code: "invalid_format" }>): string {
  switch (issue.format) {
    case "regex":
      return "Invalid";
    case "starts_with":
      return `Invalid input: must start with "${"prefix" in issue ? issue.prefix : ""}"`;
    case "ends_with":
      return `Invalid input: must end with "${"suffix" in issue ? issue.suffix : ""}"`;
    case "includes":
      return `Invalid input: must include "${"includes" in issue ? issue.includes : ""}"`;
    case "guid":
      return "Invalid uuid";
    case "ipv4":
    case "ipv6":
      return "Invalid ip";
    case "cidrv4":
    case "cidrv6":
      return "Invalid cidr";
    default:
      return `Invalid ${issue.format}`;
  }
}

function tooSmallMessage(origin: string, minimum: number | bigint, inclusive?: boolean, exact?: boolean): string {
  switch (origin) {
    case "array":
      return `Array must contain ${exact ? "exactly" : inclusive ? "at least" : "more than"} ${minimum} element(s)`;
    case "string":
      return `String must contain ${exact ? "exactly" : inclusive ? "at least" : "over"} ${minimum} character(s)`;
    case "number":
    case "int":
      return `Number must be ${exact ? "exactly equal to " : inclusive ? "greater than or equal to " : "greater than "}${minimum}`;
    case "date":
      return `Date must be ${exact ? "exactly equal to " : inclusive ? "greater than or equal to " : "greater than "}${new Date(Number(minimum))}`;
    default:
      return "Invalid input";
  }
}

function tooBigMessage(origin: string, maximum: number | bigint, inclusive?: boolean, exact?: boolean): string {
  switch (origin) {
    case "array":
      return `Array must contain ${exact ? "exactly" : inclusive ? "at most" : "less than"} ${maximum} element(s)`;
    case "string":
      return `String must contain ${exact ? "exactly" : inclusive ? "at most" : "under"} ${maximum} character(s)`;
    case "number":
    case "int":
      return `Number must be ${exact ? "exactly" : inclusive ? "less than or equal to" : "less than"} ${maximum}`;
    case "bigint":
      return `BigInt must be ${exact ? "exactly" : inclusive ? "less than or equal to" : "less than"} ${maximum}`;
    case "date":
      return `Date must be ${exact ? "exactly" : inclusive ? "smaller than or equal to" : "smaller than"} ${new Date(Number(maximum))}`;
    default:
      return "Invalid input";
  }
}

function joinValues(values: readonly unknown[], separator = " | "): string {
  return values.map(value => (typeof value === "string" ? `'${value}'` : String(value))).join(separator);
}

function stringifyBigInt(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

function parsedTypeOf(input: unknown): string {
  if (typeof input === "number") return Number.isNaN(input) ? "nan" : "number";
  if (Array.isArray(input)) return "array";
  if (input === null) return "null";
  if (input instanceof Date) return "date";
  if (input instanceof Map) return "map";
  if (input instanceof Set) return "set";
  if (typeof input === "object" && typeof (input as Promise<unknown>).then === "function") return "promise";
  return typeof input;
}
