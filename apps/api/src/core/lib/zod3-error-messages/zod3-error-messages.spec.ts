import { z } from "@hono/zod-openapi";
import { describe, expect, it } from "bun:test";

import { isoDateTime } from "@src/core/lib/iso-date-time/iso-date-time";
import { installZod3ErrorMessages, zod3ErrorMessages } from "./zod3-error-messages";

describe(installZod3ErrorMessages.name, () => {
  it("makes zod's default messages read as they did in zod 3", () => {
    z.config({ customError: undefined });

    installZod3ErrorMessages();

    expect(
      z
        .string()
        .safeParse(undefined)
        .error?.issues.map(issue => issue.message)
    ).toEqual(["Required"]);
  });
  it.each([
    ["a missing value", z.string(), undefined, "Required"],
    ["a number given for a string", z.string(), 5, "Expected string, received number"],
    ["null given for a string", z.string(), null, "Expected string, received null"],
    ["an array given for a string", z.string(), [], "Expected string, received array"],
    ["an object given for a string", z.string(), {}, "Expected string, received object"],
    ["a function given for a string", z.string(), () => undefined, "Expected string, received function"],
    ["a promise given for a string", z.string(), Promise.resolve(), "Expected string, received promise"],
    ["a date given for a string", z.string(), new Date(0), "Expected string, received date"],
    ["a map given for a string", z.string(), new Map(), "Expected string, received map"],
    ["a set given for a string", z.string(), new Set(), "Expected string, received set"],
    ["a boolean given for a number", z.number(), true, "Expected number, received boolean"],
    ["NaN given for a number", z.number(), NaN, "Expected number, received nan"],
    ["a non-numeric string coerced to a number", z.coerce.number(), "abc", "Expected number, received nan"],
    ["a float given for an integer", z.number().int(), 1.5, "Expected integer, received float"],
    ["infinity given for a number", z.number(), Infinity, "Number must be finite"],
    ["negative infinity given for a finite number", z.number().finite(), -Infinity, "Number must be finite"],
    ["an infinite string given for a number", z.number(), "Infinity", "Expected number, received string"],
    ["an infinite string coerced to a bounded number", z.coerce.number().max(100), "Infinity", "Number must be finite"],
    ["an invalid date", z.date(), new Date(Number.NaN), "Invalid date"],
    ["an unparseable string coerced to a date", z.coerce.date(), "nope", "Invalid date"],
    ["infinity given for a string", z.string(), Infinity, "Expected string, received number"],
    ["an invalid date given for a string", z.string(), new Date(Number.NaN), "Expected string, received date"],
    ["an array given for a record", z.record(z.string(), z.string()), [], "Expected object, received array"],
    ["a string given for a tuple", z.tuple([z.string()]), "a", "Expected array, received string"]
  ])("reports %s as zod 3 did", (_case, schema, input, message) => {
    expect(messagesOf(schema, input)).toEqual([message]);
  });

  it.each([
    ["a string under its minimum", z.string().min(3), "ab", "String must contain at least 3 character(s)"],
    ["a string over its maximum", z.string().max(2), "abc", "String must contain at most 2 character(s)"],
    ["a string shorter than its exact length", z.string().length(2), "a", "String must contain exactly 2 character(s)"],
    ["a string longer than its exact length", z.string().length(2), "abc", "String must contain exactly 2 character(s)"],
    ["a number under its minimum", z.number().min(1), 0, "Number must be greater than or equal to 1"],
    ["a number not above its exclusive minimum", z.number().positive(), 0, "Number must be greater than 0"],
    ["a number over its maximum", z.number().max(5), 6, "Number must be less than or equal to 5"],
    ["a number not below its exclusive maximum", z.number().negative(), 0, "Number must be less than 0"],
    ["a number that is not a multiple", z.number().multipleOf(5), 3, "Number must be a multiple of 5"],
    ["an array under its minimum", z.array(z.string()).min(1), [], "Array must contain at least 1 element(s)"],
    ["an array over its maximum", z.array(z.string()).max(1), ["a", "b"], "Array must contain at most 1 element(s)"],
    ["an array shorter than its exact length", z.array(z.string()).length(2), ["a"], "Array must contain exactly 2 element(s)"],
    ["an array longer than its exact length", z.array(z.string()).length(1), ["a", "b"], "Array must contain exactly 1 element(s)"],
    ["a set under its minimum", z.set(z.string()).min(1), new Set(), "Invalid input"],
    ["a set over its maximum", z.set(z.string()).max(0), new Set(["a"]), "Invalid input"],
    ["a bigint over its maximum", z.bigint().max(BigInt(5)), BigInt(6), "BigInt must be less than or equal to 5"],
    ["a bigint not below its exclusive maximum", z.bigint().lt(BigInt(5)), BigInt(5), "BigInt must be less than 5"],
    ["a bigint under its minimum", z.bigint().min(BigInt(5)), BigInt(4), "Invalid input"]
  ])("reports %s as zod 3 did", (_case, schema, input, message) => {
    expect(messagesOf(schema, input)).toEqual([message]);
  });

  it("reports dates outside their bounds as zod 3 did", () => {
    const bound = new Date(1_000);

    expect(messagesOf(z.date().min(bound), new Date(0))).toEqual([`Date must be greater than or equal to ${bound}`]);
    expect(messagesOf(z.date().max(bound), new Date(2_000))).toEqual([`Date must be smaller than or equal to ${bound}`]);
  });

  it.each([
    ["an email", z.string().email(), "foo", "Invalid email"],
    ["a url", z.string().url(), "nope", "Invalid url"],
    ["a uuid", z.guid(), "nope", "Invalid uuid"],
    ["a guid", z.guid(), "nope", "Invalid uuid"],
    ["an ipv4 address", z.ipv4(), "nope", "Invalid ip"],
    ["an ipv6 address", z.ipv6(), "nope", "Invalid ip"],
    ["an ipv4 range", z.cidrv4(), "nope", "Invalid cidr"],
    ["an ipv6 range", z.cidrv6(), "nope", "Invalid cidr"],
    ["a datetime", isoDateTime(), "nope", "Invalid datetime"],
    ["a pattern", z.string().regex(/^a$/), "b", "Invalid"],
    ["a prefix", z.string().startsWith("ab"), "x", 'Invalid input: must start with "ab"'],
    ["a suffix", z.string().endsWith("ab"), "x", 'Invalid input: must end with "ab"'],
    ["an inclusion", z.string().includes("ab"), "x", 'Invalid input: must include "ab"']
  ])("reports a string that is not %s as zod 3 did", (_case, schema, input, message) => {
    expect(messagesOf(schema, input)).toEqual([message]);
  });

  it.each([
    ["a string outside an enum", z.enum(["a", "b"]), "c", "Invalid enum value. Expected 'a' | 'b', received 'c'"],
    ["a missing enum value", z.enum(["a", "b"]), undefined, "Required"],
    ["a number given for a string enum", z.enum(["a", "b"]), 5, "Expected 'a' | 'b', received number"],
    ["a different string literal", z.literal("x"), "y", 'Invalid literal value, expected "x"'],
    ["a different number literal", z.literal(5), 4, "Invalid literal value, expected 5"],
    ["a different bigint literal", z.literal(BigInt(5)), BigInt(4), 'Invalid literal value, expected "5"'],
    ["a value matching no union option", z.union([z.string(), z.number()]), true, "Invalid input"],
    ["a failed refinement", z.string().refine(value => value === "a"), "b", "Invalid input"]
  ])("reports %s as zod 3 did", (_case, schema, input, message) => {
    expect(messagesOf(schema, input)).toEqual([message]);
  });

  it("lists the keys a strict object does not recognize", () => {
    expect(messagesOf(z.object({ a: z.string() }).strict(), { a: "x", b: 1, c: 2 })).toEqual(["Unrecognized key(s) in object: 'b', 'c'"]);
  });

  it("lists the expected discriminators when none matches", () => {
    const schema = z.discriminatedUnion("type", [z.object({ type: z.literal("a") }), z.object({ type: z.literal("b") })]);

    expect(messagesOf(schema, { type: "c" })).toEqual(["Invalid discriminator value. Expected 'a' | 'b'"]);
  });

  it("reports the first issue of a record key its key schema refuses", () => {
    const schema = z.record(z.string().regex(/^[A-Z]+$/, { message: "Keys are upper case." }), z.string());

    expect(messagesOf(schema, { lower: "x" })).toEqual(["Keys are upper case."]);
  });

  it("leaves a message the schema sets itself untouched", () => {
    expect(messagesOf(z.string().min(1, { message: "Name is required." }), "")).toEqual(["Name is required."]);
  });

  it("falls back to a generic message for an issue it has no wording for", () => {
    expect(zod3ErrorMessages({ code: "custom", input: "x" })).toBe("Invalid input");
  });

  function messagesOf(schema: z.ZodType, input: unknown) {
    installZod3ErrorMessages();
    const result = schema.safeParse(input);
    return result.error?.issues.map(issue => issue.message);
  }
});
